import React, { useCallback } from "react";
import { FileDiff, Pencil, Play, Trash2, Zap } from "lucide-react";
import type {
  CosmosLayoutNode,
  CosmosReviewStatus,
  CosmosWorkerNode,
} from "../../utils/zenDispatchCosmos";
import { FlowStageChip } from "../flow/FlowStageChip";

export interface CosmosPrTone {
  fg: string;
  bg: string;
  soft: string;
  border: string;
  label: string;
  urgent: boolean;
}

export function getCosmosPrTone(
  reviewStatus: CosmosReviewStatus,
  prNumber: number | null,
  primaryReviewer: string | null,
  actionableCount: number
): CosmosPrTone | null {
  if (prNumber === null) return null;
  if (reviewStatus === "changes_requested") {
    return {
      fg: "var(--action-fg)",
      bg: "color-mix(in srgb, var(--action-fg) 16%, var(--modal-bg))",
      soft: "color-mix(in srgb, var(--action-fg) 12%, transparent)",
      border: "var(--action-fg)",
      label: primaryReviewer ? `수정요청 @${primaryReviewer}` : "수정요청",
      urgent: true,
    };
  }
  if (reviewStatus === "commented") {
    return {
      fg: "var(--ready-fg)",
      bg: "color-mix(in srgb, var(--ready-fg) 16%, var(--modal-bg))",
      soft: "color-mix(in srgb, var(--ready-fg) 12%, transparent)",
      border: "var(--ready-fg)",
      label: `코멘트 ${Math.max(1, actionableCount)}`,
      urgent: false,
    };
  }
  if (reviewStatus === "approved") {
    return {
      fg: "var(--ready-fg)",
      bg: "color-mix(in srgb, var(--ready-fg) 15%, var(--modal-bg))",
      soft: "color-mix(in srgb, var(--ready-fg) 10%, transparent)",
      border: "var(--ready-fg)",
      label: "승인됨",
      urgent: false,
    };
  }
  return {
    fg: "var(--accent)",
    bg: "color-mix(in srgb, var(--accent) 15%, var(--modal-bg))",
    soft: "color-mix(in srgb, var(--accent) 10%, transparent)",
    border: "var(--accent)",
    label: "오픈 PR",
    urgent: false,
  };
}

function getStatusDotColor(state: CosmosWorkerNode["state"]): string {
  if (state === "ai_idle") return "var(--ready-fg)";
  if (state === "running") return "var(--run-fg)";
  return "var(--text-muted)";
}

function getStatusLabel(state: CosmosWorkerNode["state"]): string {
  if (state === "ai_idle") return "AI대기";
  if (state === "running") return "작업중";
  return "빈 슬롯";
}

interface ZenDispatchPlanetNodeProps {
  node: CosmosWorkerNode;
  layout: CosmosLayoutNode;
  isSelected: boolean;
  isSpotlight: boolean;
  isDimmed: boolean;
  isLaunching: boolean;
  isWaking: boolean;
  registerBodyEl: (cardKey: string, el: HTMLDivElement | null) => void;
  onSelect: (node: CosmosWorkerNode) => void;
  onHoverChange: (cardKey: string | null) => void;
  onReviewFix: (node: CosmosWorkerNode) => void;
  onWakeAi: (node: CosmosWorkerNode) => void;
  onEdit: (node: CosmosWorkerNode) => void;
  onDiff: (node: CosmosWorkerNode) => void;
  onTeardown: (node: CosmosWorkerNode) => void;
}

const ReticleOverlay = React.memo(function ReticleOverlay() {
  return (
    <svg
      className="zen-dispatch-reticle pointer-events-none absolute -inset-2 w-[calc(100%+16px)] h-[calc(100%+16px)] overflow-visible"
      viewBox="0 0 120 60"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path
        d="M 10 2 L 2 2 L 2 14"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M 110 2 L 118 2 L 118 14"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M 10 58 L 2 58 L 2 46"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M 110 58 L 118 58 L 118 46"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
});

export const ZenDispatchPlanetNode = React.memo(
  function ZenDispatchPlanetNode({
    node,
    layout,
    isSelected,
    isSpotlight,
    isDimmed,
    isLaunching,
    isWaking,
    registerBodyEl,
    onSelect,
    onHoverChange,
    onReviewFix,
    onWakeAi,
    onEdit,
    onDiff,
    onTeardown,
  }: ZenDispatchPlanetNodeProps) {
    const tone = getCosmosPrTone(
      node.reviewStatus,
      node.prNumber,
      node.primaryReviewer,
      node.actionableCount
    );
    const isMerged = node.worker.worktree.is_merged;
    const isMain = node.worker.worktree.is_main;
    const hasPr = node.prNumber !== null && tone !== null;
    const hasActionable =
      Boolean(node.authoredReview) &&
      (node.reviewStatus === "changes_requested" ||
        node.reviewStatus === "commented");
    const isLocked = isSelected || isSpotlight;

    const handleBodyRef = useCallback(
      (el: HTMLDivElement | null) => {
        registerBodyEl(node.cardKey, el);
      },
      [registerBodyEl, node.cardKey]
    );

    const handleClick = useCallback(() => {
      onSelect(node);
    }, [onSelect, node]);

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(node);
        }
      },
      [onSelect, node]
    );

    const handleMouseEnter = useCallback(() => {
      onHoverChange(node.cardKey);
    }, [onHoverChange, node.cardKey]);

    const handleMouseLeave = useCallback(() => {
      onHoverChange(null);
    }, [onHoverChange]);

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
      node.prNumber ? `PR #${node.prNumber}` : null,
      node.prTitle,
      node.displayName || node.worker.worktree.branch,
      node.note ? `메모: ${node.note}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const stampOverlay = isLaunching ? (
      <span
        className="zen-dispatch-stamp-pop pointer-events-none absolute left-1/2 top-1/2 z-30 px-3 py-0.5 rounded-full font-mono-code text-[11px] font-black tracking-wider"
        style={{
          background: "var(--modal-bg)",
          color: "var(--ready-fg)",
          border: "2px solid var(--ready-fg)",
        }}
      >
        DISPATCHED!
      </span>
    ) : null;

    const zIndex = isSpotlight ? 34 : isSelected ? 30 : 20 - layout.ring * 2;
    const placeHoverActionBelow = layout.y < 18;
    const hoverActionWrapCls = placeHoverActionBelow
      ? "zen-dispatch-hover-action zen-dispatch-hover-action-below absolute top-full right-2 pt-1.5 z-20"
      : "zen-dispatch-hover-action absolute bottom-full right-2 pb-1.5 z-20";

    return (
      <div
        role="button"
        tabIndex={0}
        title={tooltip}
        aria-pressed={isSelected}
        data-active={isSelected ? "true" : "false"}
        data-spotlight={isSpotlight ? "true" : "false"}
        data-dimmed={isDimmed ? "true" : "false"}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className="zen-dispatch-planet-anchor pointer-events-auto focus:outline-none"
        style={{
          left: `${layout.x}%`,
          top: `${layout.y}%`,
          zIndex,
        }}
      >
        {hasPr && !isMerged ? (
          <div
            ref={handleBodyRef}
            className="zen-dispatch-planet-body relative inline-flex items-center gap-2.5 pl-2 pr-3 py-1.5 rounded-full border-[1.5px] cursor-pointer whitespace-nowrap"
            style={{
              borderColor: isSelected ? "var(--accent)" : tone.border,
              background: `radial-gradient(circle at 22% 50%, ${tone.soft} 0%, var(--modal-bg) 72%)`,
            }}
          >
            {isLocked && <ReticleOverlay />}

            <span className="relative inline-flex items-center justify-center shrink-0">
              {tone.urgent && (
                <>
                  <span
                    className="zen-dispatch-breath pointer-events-none absolute -inset-1 rounded-full"
                    style={{ border: `1.5px solid ${tone.fg}` }}
                  />
                  <svg
                    width="46"
                    height="46"
                    viewBox="0 0 46 46"
                    className="pointer-events-none absolute"
                    aria-hidden="true"
                  >
                    <g className="zen-dispatch-orbit">
                      <circle cx="23" cy="2.5" r="2.3" fill={tone.fg} />
                    </g>
                  </svg>
                </>
              )}
              <span
                className="zen-dispatch-pr-num relative z-10 px-2.5 py-1 rounded-full text-sm sm:text-base font-black font-mono-code leading-none"
                style={{
                  background: tone.bg,
                  color: tone.fg,
                }}
              >
                #{node.prNumber}
              </span>
            </span>

            <div className="min-w-0 text-left">
              <div className="flex items-center gap-1.5 min-w-0">
                <div
                  className="text-xs font-bold truncate max-w-[140px]"
                  style={{ color: "var(--text-primary)" }}
                >
                  {node.label}
                </div>
                {node.projectId && (
                  <FlowStageChip
                    projectId={node.projectId}
                    projectName={node.worker.project.name}
                    worktreePath={node.worker.worktree.path}
                    branch={node.worker.worktree.branch}
                    sessionAddress={node.worker.aiSession?.address ?? null}
                    omitPrPrefix={node.prNumber !== null}
                    returnToZenInbox={false}
                  />
                )}
              </div>
              <div className="flex items-center gap-1.5 text-[11px]">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    node.state === "running" ? "zen-dispatch-pulsar" : ""
                  }`}
                  style={{ background: getStatusDotColor(node.state) }}
                />
                <span
                  className="font-mono-code"
                  style={{ color: "var(--text-muted)" }}
                >
                  {getStatusLabel(node.state)}
                </span>
                {(node.reviewStatus === "changes_requested" ||
                  node.reviewStatus === "commented") && (
                  <span className="font-semibold" style={{ color: tone.fg }}>
                    · {tone.label}
                  </span>
                )}
              </div>
            </div>

            <div className={hoverActionWrapCls}>
              <div
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border shrink-0"
                style={{
                  background: "var(--modal-bg)",
                  borderColor: "var(--card-border)",
                  boxShadow: "0 4px 12px rgba(0, 0, 0, 0.24)",
                }}
              >
                {hasActionable && (
                  <button
                    type="button"
                    onClick={handleFixClick}
                    title="리뷰 지적 반영 프롬프트 열기"
                    className="inline-flex items-center justify-center w-6 h-6 rounded-full cursor-pointer"
                    style={{
                      background: tone.bg,
                      color: tone.fg,
                      border: `1px solid ${tone.border}`,
                    }}
                  >
                    <Zap className="w-3 h-3" />
                  </button>
                )}
                {node.state === "empty" && (
                  <button
                    type="button"
                    disabled={isWaking}
                    onClick={handleWakeClick}
                    title="AI 깨우기"
                    className="inline-flex items-center justify-center w-6 h-6 rounded-full cursor-pointer disabled:opacity-50"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                      border: "1px solid var(--accent-border)",
                    }}
                  >
                    <Play className="w-2.5 h-2.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleEditClick}
                  title="워크트리 이름·PR 편집"
                  className="inline-flex items-center justify-center w-5 h-5 rounded-full cursor-pointer"
                  style={{
                    background: "var(--input-bg)",
                    color: "var(--text-muted)",
                    border: "1px solid var(--pill-border)",
                  }}
                >
                  <Pencil className="w-2.5 h-2.5" />
                </button>
                <button
                  type="button"
                  onClick={handleDiffClick}
                  title="Diff 보기"
                  className="inline-flex items-center justify-center w-5 h-5 rounded-full cursor-pointer"
                  style={{
                    background: "var(--input-bg)",
                    color: "var(--text-muted)",
                    border: "1px solid var(--pill-border)",
                  }}
                >
                  <FileDiff className="w-2.5 h-2.5" />
                </button>
              </div>
            </div>

            {stampOverlay}
          </div>
        ) : isMerged ? (
          <div
            ref={handleBodyRef}
            className="zen-dispatch-planet-body relative inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-dashed cursor-pointer whitespace-nowrap"
            style={{
              background: "var(--modal-bg)",
              borderColor: isSelected ? "var(--accent)" : "var(--ready-fg)",
              opacity: 0.85,
            }}
          >
            {isLocked && <ReticleOverlay />}
            {node.prNumber !== null && (
              <span
                className="zen-dispatch-pr-num text-xs font-bold font-mono-code"
                style={{ color: "var(--ready-fg)" }}
              >
                #{node.prNumber}
              </span>
            )}
            <span
              className="text-xs font-medium truncate max-w-[115px]"
              style={{ color: "var(--text-secondary)" }}
            >
              {node.label}
            </span>
            {node.projectId && (
              <FlowStageChip
                projectId={node.projectId}
                projectName={node.worker.project.name}
                worktreePath={node.worker.worktree.path}
                branch={node.worker.worktree.branch}
                sessionAddress={node.worker.aiSession?.address ?? null}
                omitPrPrefix={node.prNumber !== null}
                returnToZenInbox={false}
              />
            )}
            <span
              className="px-1.5 py-0.5 rounded-full text-[10px] font-mono-code font-bold"
              style={{
                background: "var(--ready-soft)",
                color: "var(--ready-fg)",
              }}
            >
              MERGED
            </span>
            {!isMain && (
              <div className={hoverActionWrapCls}>
                <button
                  type="button"
                  onClick={handleTeardownClick}
                  title="머지된 워크트리 정리"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer"
                  style={{
                    background: "var(--modal-bg)",
                    color: "var(--text-secondary)",
                    border: "1px solid var(--pill-border)",
                    boxShadow: "0 4px 12px rgba(0, 0, 0, 0.24)",
                  }}
                >
                  <Trash2 className="w-2.5 h-2.5" />
                  <span>정리</span>
                </button>
              </div>
            )}
            {stampOverlay}
          </div>
        ) : (
          <div
            ref={handleBodyRef}
            className="zen-dispatch-planet-body relative inline-flex items-center gap-2 px-3 py-1.5 rounded-full border cursor-pointer whitespace-nowrap"
            style={{
              background: "var(--modal-bg)",
              borderColor: isSelected ? "var(--accent)" : "var(--card-border)",
              opacity: node.state === "empty" ? 0.82 : 1,
            }}
          >
            {isLocked && <ReticleOverlay />}
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                node.state === "running" ? "zen-dispatch-pulsar" : ""
              }`}
              style={{ background: getStatusDotColor(node.state) }}
            />
            <span
              className="text-xs font-semibold font-mono-code truncate max-w-[138px]"
              style={{ color: "var(--text-primary)" }}
            >
              {node.label}
            </span>
            {node.projectId && (
              <FlowStageChip
                projectId={node.projectId}
                projectName={node.worker.project.name}
                worktreePath={node.worker.worktree.path}
                branch={node.worker.worktree.branch}
                sessionAddress={node.worker.aiSession?.address ?? null}
                omitPrPrefix={node.prNumber !== null}
                returnToZenInbox={false}
              />
            )}
            <span
              className="text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              {getStatusLabel(node.state)}
            </span>

            <div className={hoverActionWrapCls}>
              <div
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border shrink-0"
                style={{
                  background: "var(--modal-bg)",
                  borderColor: "var(--card-border)",
                  boxShadow: "0 4px 12px rgba(0, 0, 0, 0.24)",
                }}
              >
                {node.state === "empty" && (
                  <button
                    type="button"
                    disabled={isWaking}
                    onClick={handleWakeClick}
                    title="AI 깨우기"
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold cursor-pointer disabled:opacity-50"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                      border: "1px solid var(--accent-border)",
                    }}
                  >
                    <Play className="w-2.5 h-2.5" />
                    <span>깨우기</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleEditClick}
                  title="워크트리 이름·PR 편집"
                  className="inline-flex items-center justify-center w-5 h-5 rounded-full cursor-pointer"
                  style={{
                    background: "var(--input-bg)",
                    color: "var(--text-muted)",
                    border: "1px solid var(--pill-border)",
                  }}
                >
                  <Pencil className="w-2.5 h-2.5" />
                </button>
                <button
                  type="button"
                  onClick={handleDiffClick}
                  title="Diff 보기"
                  className="inline-flex items-center justify-center w-5 h-5 rounded-full cursor-pointer"
                  style={{
                    background: "var(--input-bg)",
                    color: "var(--text-muted)",
                    border: "1px solid var(--pill-border)",
                  }}
                >
                  <FileDiff className="w-2.5 h-2.5" />
                </button>
                {!isMain && (
                  <button
                    type="button"
                    onClick={handleTeardownClick}
                    title="워크트리 정리"
                    className="inline-flex items-center justify-center w-5 h-5 rounded-full cursor-pointer"
                    style={{
                      background: "var(--input-bg)",
                      color: "var(--text-muted)",
                      border: "1px solid var(--pill-border)",
                    }}
                  >
                    <Trash2 className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            </div>

            {stampOverlay}
          </div>
        )}
      </div>
    );
  }
);
