import React, { useCallback, useRef } from "react";
import { ChevronLeft, ChevronRight, FolderPlus } from "lucide-react";
import type { CosmosProjectCluster } from "../../utils/zenDispatchCosmos";
import { getCosmosPrTone } from "./ZenDispatchPlanetNode";

export function RepoFolderIcon({
  color,
  size = 14,
}: {
  color: string;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
      aria-hidden="true"
    >
      <path d="M3 7a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.6L12 7h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
    </svg>
  );
}

interface ZenDispatchHorizonDockProps {
  visibleCollapsed: readonly CosmosProjectCluster[];
  totalCollapsedCount: number;
  positions: Record<string, { x: number; y: number }>;
  page: number;
  totalPages: number;
  compactStage?: boolean;
  onChangePage: (nextPage: number) => void;
  onActivateProject: (
    projectId: string,
    fromPos?: { x: number; y: number }
  ) => void;
  onJumpToPr: (
    projectId: string,
    cardKey: string,
    fromPos?: { x: number; y: number }
  ) => void;
  onHoverCollapsed: (projectId: string | null) => void;
  onAddProject: () => void;
}

export const ZenDispatchHorizonDock = React.memo(
  function ZenDispatchHorizonDock({
    visibleCollapsed,
    totalCollapsedCount,
    positions,
    page,
    totalPages,
    compactStage = false,
    onChangePage,
    onActivateProject,
    onJumpToPr,
    onHoverCollapsed,
    onAddProject,
  }: ZenDispatchHorizonDockProps) {
    const handlePrevPage = useCallback(() => {
      onChangePage((page - 1 + totalPages) % totalPages);
    }, [onChangePage, page, totalPages]);

    const handleNextPage = useCallback(() => {
      onChangePage((page + 1) % totalPages);
    }, [onChangePage, page, totalPages]);

    const lastWheelAtRef = useRef(0);

    const handleWheel = useCallback(
      (e: React.WheelEvent) => {
        if (totalPages <= 1) return;
        if (Math.abs(e.deltaY) < 8 && Math.abs(e.deltaX) < 8) return;
        const now = performance.now();
        if (now - lastWheelAtRef.current < 180) return;
        lastWheelAtRef.current = now;
        const dir = e.deltaY + e.deltaX > 0 ? 1 : -1;
        onChangePage((page + dir + totalPages) % totalPages);
      },
      [onChangePage, page, totalPages]
    );

    return (
      <>
        {/* Centered horizon divider chip along the downward-convex curve (74.4%) */}
        <div
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 z-10"
          style={{ left: "50%", top: "74.4%" }}
        >
          <span
            className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-[11px] font-semibold"
            style={{
              background: "var(--shell-solid)",
              border: "1px solid var(--pill-border)",
              color: "var(--text-muted)",
            }}
          >
            <RepoFolderIcon color="var(--text-muted)" size={12} />
            <span>
              {totalCollapsedCount > 0
                ? `다른 프로젝트 (${totalCollapsedCount})`
                : "프로젝트 추가"}
            </span>
            {totalPages > 1 && (
              <span
                className="font-mono-code text-[10px] pl-1"
                style={{ color: "var(--text-faint)" }}
              >
                {page + 1}/{totalPages}
              </span>
            )}
          </span>
        </div>

        {/* Bottom basin interactive zone (wheel pagination across empty space below horizon) */}
        {totalPages > 1 && (
          <div
            onWheel={handleWheel}
            className="pointer-events-auto absolute inset-x-0 bottom-0 h-[27%] z-10"
            aria-hidden="true"
          />
        )}

        {totalPages > 1 && (
          <>
            <button
              type="button"
              onClick={handlePrevPage}
              title="이전 프로젝트 페이지"
              aria-label="이전 프로젝트 페이지"
              className="pointer-events-auto jjdr-pill absolute -translate-y-1/2 z-25 w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer"
              style={{
                left: "1.6%",
                top: "87.5%",
                color: "var(--text-secondary)",
              }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleNextPage}
              title="다음 프로젝트 페이지"
              aria-label="다음 프로젝트 페이지"
              className="pointer-events-auto jjdr-pill absolute -translate-y-1/2 z-25 w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer"
              style={{
                right: "1.6%",
                top: "87.5%",
                color: "var(--text-secondary)",
              }}
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </>
        )}

        {totalCollapsedCount === 0 && (
          <div
            className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 z-15"
            style={{ left: "50%", top: "87.5%" }}
          >
            <button
              type="button"
              onClick={onAddProject}
              className="jjdr-pill inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>다른 저장소 등록하기</span>
            </button>
          </div>
        )}

        {visibleCollapsed.map((cluster) => {
          const pos = positions[cluster.project.id];
          if (!pos) return null;
          const proj = cluster.project;
          const visiblePrs = cluster.prNodes.slice(0, 3);
          const extraPrCount = Math.max(
            0,
            cluster.prNodes.length - visiblePrs.length
          );
          const hasUrgent = cluster.hasUrgentReview;

          return (
            <div
              key={proj.id}
              role="button"
              tabIndex={0}
              title={`클릭하여 ${proj.name} 프로젝트 펼치기`}
              onClick={() => onActivateProject(proj.id, pos)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onActivateProject(proj.id, pos);
                }
              }}
              onMouseEnter={() => onHoverCollapsed(proj.id)}
              onMouseLeave={() => onHoverCollapsed(null)}
              onWheel={handleWheel}
              className={`pointer-events-auto zen-dispatch-distant-project z-20 flex items-center gap-2.5 pl-2.5 pr-3.5 py-2 rounded-[22px] border cursor-pointer focus:outline-none ${
                compactStage ? "max-w-[195px]" : "max-w-[235px]"
              }`}
              style={{
                left: `${pos.x}%`,
                top: `${pos.y}%`,
                borderColor: hasUrgent
                  ? "var(--action-fg)"
                  : `color-mix(in srgb, ${proj.color} 45%, var(--card-border))`,
                background: `radial-gradient(circle at 18% 50%, color-mix(in srgb, ${proj.color} 13%, transparent) 0%, var(--modal-bg) 74%)`,
              }}
            >
              {/* Distinct project hub disc: dual elliptical orbit rings + repo icon */}
              <div className="relative w-10 h-10 flex items-center justify-center shrink-0">
                <svg
                  width="40"
                  height="40"
                  viewBox="0 0 44 44"
                  className="pointer-events-none absolute inset-0"
                  aria-hidden="true"
                >
                  <ellipse
                    cx="22"
                    cy="22"
                    rx="20"
                    ry="10.5"
                    transform="rotate(-24 22 22)"
                    fill="none"
                    stroke={proj.color}
                    strokeWidth="1.15"
                    opacity="0.52"
                  />
                  <ellipse
                    cx="22"
                    cy="22"
                    rx="20"
                    ry="10.5"
                    transform="rotate(28 22 22)"
                    fill="none"
                    stroke={proj.color}
                    strokeWidth="1"
                    strokeDasharray="3 3"
                    opacity="0.38"
                  />
                  <g className="zen-dispatch-orbit-slow">
                    <circle
                      cx="22"
                      cy="3"
                      r="2.1"
                      fill={hasUrgent ? "var(--action-fg)" : proj.color}
                    />
                  </g>
                </svg>
                {hasUrgent && (
                  <span
                    className="zen-dispatch-breath pointer-events-none absolute inset-1 rounded-full"
                    style={{ border: "1.5px solid var(--action-fg)" }}
                  />
                )}
                <span
                  className="relative z-10 w-6 h-6 rounded-full inline-flex items-center justify-center"
                  style={{
                    background: `color-mix(in srgb, ${proj.color} 16%, var(--input-bg))`,
                    border: `1.5px solid ${proj.color}`,
                  }}
                >
                  <RepoFolderIcon color={proj.color} size={12} />
                </span>
              </div>

              {/* Project title + standby count + direct-jump mini PR chips */}
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="text-xs font-black tracking-tight truncate"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {proj.name}
                  </span>
                  <span
                    className="px-1.5 py-0.2 rounded-full text-[10px] font-mono-code shrink-0"
                    style={{
                      background: "var(--input-bg)",
                      color: "var(--text-muted)",
                    }}
                  >
                    {cluster.nodes.length}개
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  {visiblePrs.length > 0 ? (
                    visiblePrs.map((prNode) => {
                      const tone = getCosmosPrTone(
                        prNode.reviewStatus,
                        prNode.prNumber,
                        prNode.primaryReviewer,
                        prNode.actionableCount
                      );
                      if (!tone || prNode.prNumber === null) return null;
                      return (
                        <button
                          key={prNode.cardKey}
                          type="button"
                          title={`${proj.name} · PR #${prNode.prNumber} 바로 열기`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onJumpToPr(proj.id, prNode.cardKey, pos);
                          }}
                          className="zen-dispatch-pr-num inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-black font-mono-code cursor-pointer hover:scale-105 transition-transform"
                          style={{
                            background: tone.bg,
                            color: tone.fg,
                            border: `1px solid ${tone.border}`,
                          }}
                        >
                          #{prNode.prNumber}
                        </button>
                      );
                    })
                  ) : (
                    <span
                      className="text-[11px] font-mono-code"
                      style={{ color: "var(--text-muted)" }}
                    >
                      PR 없음
                    </span>
                  )}
                  {extraPrCount > 0 && (
                    <span
                      className="text-[10px] font-mono-code"
                      style={{ color: "var(--text-muted)" }}
                    >
                      +{extraPrCount}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </>
    );
  }
);
