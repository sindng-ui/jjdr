import React, { useCallback } from "react";
import {
  COSMOS_ACTIVE_CENTER,
  type CosmosLayoutNode,
  type CosmosProjectCluster,
  type CosmosWorkerNode,
} from "../../utils/zenDispatchCosmos";
import { getCosmosPrTone } from "./ZenDispatchPlanetNode";

export function computeCollapsedFilamentCurve(
  pos: { x: number; y: number },
  idx: number,
  total: number
) {
  const cx = (COSMOS_ACTIVE_CENTER.x / 100) * 1000;
  const cy = (COSMOS_ACTIVE_CENTER.y / 100) * 610;
  const tx = (pos.x / 100) * 1000;
  const ty = (pos.y / 100) * 610;
  const sideBias = (idx - (total - 1) / 2) * 65;
  const c1x = cx + sideBias * 0.5;
  const c1y = cy + (ty - cy) * 0.44;
  const c2x = tx - sideBias * 0.3;
  const c2y = ty - (ty - cy) * 0.32;
  return { x0: tx, y0: ty, cx1: c2x, cy1: c2y, cx2: c1x, cy2: c1y, x3: cx, y3: cy };
}

interface ZenDispatchCosmosSvgLayerProps {
  activeColor: string;
  visibleNodes: readonly CosmosWorkerNode[];
  positions: Record<string, CosmosLayoutNode>;
  selectedCardKey: string | null;
  hasQuery: boolean;
  matchedSet: ReadonlySet<string>;
  visibleCollapsed: readonly CosmosProjectCluster[];
  collapsedPositions: Record<string, { x: number; y: number }>;
  hoveredCollapsedId: string | null;
  motionActive: boolean;
  registerSignalDot: (projectId: string, el: SVGCircleElement | null) => void;
}

const CollapsedSignalDot = React.memo(function CollapsedSignalDot({
  projectId,
  cx,
  cy,
  fill,
  registerSignalDot,
}: {
  projectId: string;
  cx: number;
  cy: number;
  fill: string;
  registerSignalDot: (projectId: string, el: SVGCircleElement | null) => void;
}) {
  const handleRef = useCallback(
    (el: SVGCircleElement | null) => {
      registerSignalDot(projectId, el);
    },
    [projectId, registerSignalDot]
  );
  return (
    <circle ref={handleRef} cx={cx} cy={cy} r="3" fill={fill} opacity="0.78" />
  );
});

/**
 * Layer 1 SVG for Zen Dispatch Cosmos:
 * - Downward-convex (∪) curved horizon separating active worktrees from bottom projects
 * - 3 calm elliptical orbits around the active project core
 * - Distant perspective dashed filaments + signal dots to collapsed projects
 * - Active curved filaments linking center core to visible worktree nodes
 */
export const ZenDispatchCosmosSvgLayer = React.memo(
  function ZenDispatchCosmosSvgLayer({
    activeColor,
    visibleNodes,
    positions,
    selectedCardKey,
    hasQuery,
    matchedSet,
    visibleCollapsed,
    collapsedPositions,
    hoveredCollapsedId,
    motionActive,
    registerSignalDot,
  }: ZenDispatchCosmosSvgLayerProps) {
    const cx = (COSMOS_ACTIVE_CENTER.x / 100) * 1000;
    const cy = (COSMOS_ACTIVE_CENTER.y / 100) * 610;

    return (
      <svg
        viewBox="0 0 1000 610"
        preserveAspectRatio="none"
        className="absolute inset-0 w-full h-full pointer-events-none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="zenHorizonRim" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--card-border)" stopOpacity="0.1" />
            <stop offset="28%" stopColor={activeColor} stopOpacity="0.42" />
            <stop offset="50%" stopColor="var(--accent)" stopOpacity="0.65" />
            <stop offset="72%" stopColor={activeColor} stopOpacity="0.42" />
            <stop offset="100%" stopColor="var(--card-border)" stopOpacity="0.1" />
          </linearGradient>

          {visibleCollapsed.map((c, idx) => {
            const pos = collapsedPositions[c.project.id];
            if (!pos) return null;
            const tx = (pos.x / 100) * 1000;
            const ty = (pos.y / 100) * 610;
            const isHov = hoveredCollapsedId === c.project.id;
            const strokeCol = isHov
              ? c.project.color
              : c.hasUrgentReview
              ? "var(--action-fg)"
              : c.project.color;
            return (
              <linearGradient
                key={c.project.id}
                id={`zen-dist-grad-${idx}`}
                gradientUnits="userSpaceOnUse"
                x1={tx}
                y1={ty}
                x2={cx}
                y2={cy}
              >
                <stop
                  offset="0%"
                  stopColor={strokeCol}
                  stopOpacity={isHov ? "0.78" : "0.4"}
                />
                <stop
                  offset="48%"
                  stopColor={strokeCol}
                  stopOpacity={isHov ? "0.35" : "0.06"}
                />
                <stop
                  offset="100%"
                  stopColor={strokeCol}
                  stopOpacity={isHov ? "0.52" : "0.18"}
                />
              </linearGradient>
            );
          })}
        </defs>

        {/* Downward-convex horizon & deeper bottom basin */}
        <path
          d="M 0,428 Q 500,480 1000,428 L 1000,610 L 0,610 Z"
          fill="color-mix(in srgb, var(--shell-solid) 88%, var(--modal-bg))"
        />
        <path
          d="M 0,452 Q 500,502 1000,452"
          fill="none"
          stroke="var(--card-border)"
          strokeWidth="1"
          strokeDasharray="2 8"
          opacity="0.3"
        />
        <path
          d="M 0,428 Q 500,480 1000,428"
          fill="none"
          stroke={activeColor}
          strokeWidth="3.5"
          opacity="0.09"
        />
        <path
          d="M 0,428 Q 500,480 1000,428"
          fill="none"
          stroke="url(#zenHorizonRim)"
          strokeWidth="1.4"
        />

        {/* 3 calm elliptical orbits around active core */}
        <ellipse
          cx={cx}
          cy={cy}
          rx={180}
          ry={88}
          fill="none"
          stroke={activeColor}
          strokeWidth="1.05"
          strokeDasharray="4 6"
          opacity="0.26"
        />
        <ellipse
          cx={cx}
          cy={cy}
          rx={280}
          ry={132}
          fill="none"
          stroke={activeColor}
          strokeWidth="1.05"
          strokeDasharray="3 7"
          opacity="0.17"
        />
        <ellipse
          cx={cx}
          cy={cy}
          rx={372}
          ry={172}
          fill="none"
          stroke={activeColor}
          strokeWidth="1.05"
          strokeDasharray="2 8"
          opacity="0.11"
        />

        {/* Distant perspective dashed filaments to collapsed projects */}
        {visibleCollapsed.map((c, idx) => {
          const pos = collapsedPositions[c.project.id];
          if (!pos) return null;
          const curve = computeCollapsedFilamentCurve(
            pos,
            idx,
            visibleCollapsed.length
          );
          const isHov = hoveredCollapsedId === c.project.id;
          const d = `M ${curve.x0} ${curve.y0} C ${curve.cx1} ${curve.cy1}, ${curve.cx2} ${curve.cy2}, ${curve.x3} ${curve.y3}`;
          const hasSig = c.hasUrgentReview || c.hasCommentReview;

          return (
            <g key={c.project.id}>
              <path
                d={d}
                fill="none"
                stroke={`url(#zen-dist-grad-${idx})`}
                strokeWidth={isHov ? 2 : 1.15}
                strokeDasharray={isHov ? "4 4" : "2 7"}
              />
              {hasSig && motionActive && (
                <CollapsedSignalDot
                  projectId={c.project.id}
                  cx={curve.x0}
                  cy={curve.y0}
                  fill={c.hasUrgentReview ? "var(--action-fg)" : "var(--ready-fg)"}
                  registerSignalDot={registerSignalDot}
                />
              )}
            </g>
          );
        })}

        {/* Active project curved filaments from center core to visible worktrees */}
        {visibleNodes.map((node) => {
          const b = positions[node.cardKey];
          if (!b) return null;
          const px = (b.x / 100) * 1000;
          const py = (b.y / 100) * 610;
          const mx = (cx + px) / 2;
          const my = (cy + py) / 2;
          const bend = (Math.sin(b.phase) >= 0 ? 1 : -1) * 28;
          const isSelected = selectedCardKey === node.cardKey;
          const isDimmed = hasQuery && !matchedSet.has(node.cardKey);
          const tone = getCosmosPrTone(
            node.reviewStatus,
            node.prNumber,
            node.primaryReviewer,
            node.actionableCount
          );
          const strokeCol = isSelected && tone ? tone.fg : activeColor;
          const d = `M ${cx} ${cy} Q ${mx + bend} ${my - bend * 0.6}, ${px} ${py}`;
          return (
            <path
              key={node.cardKey}
              d={d}
              fill="none"
              stroke={strokeCol}
              strokeWidth={isSelected ? 2.1 : 1.25}
              strokeLinecap="round"
              opacity={isDimmed ? 0.07 : isSelected ? 0.8 : 0.32}
            />
          );
        })}
      </svg>
    );
  }
);
