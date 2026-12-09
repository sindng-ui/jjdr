import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Home,
  MoreHorizontal,
  Terminal,
} from "lucide-react";
import type {
  EnrichedSession,
  ProjectConfig,
  WorktreeInfo,
} from "../../types/domain";
import { formatElapsed } from "../../utils/format";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  isPermissionApprovalPending,
  normalizePath,
} from "../../workers/dashboardLogic";
import { pickPreferredWorktreeSession } from "../../utils/worktreeSessions";
import { extractLiveActivityDigest } from "../../utils/quickReply";
import {
  approveTerminal,
  launchSession,
} from "../../services/tauriBridge";
import { acknowledgeReadySession } from "../../utils/sessionAck";
import { isAutoReviewWorktreePath } from "../../utils/radarAutoReview";

interface RadarWorktreeRowProps {
  project: ProjectConfig;
  worktree: WorktreeInfo;
  sessions: EnrichedSession[];
  isDragging?: boolean;
  isDropTarget?: boolean;
  onStartDrag?: (id: string, e: React.PointerEvent<HTMLElement>) => void;
  shouldSuppressClick?: () => boolean;
  showProjectBadge?: boolean;
  unreorderable?: boolean;
}

/**
 * High-legibility calm 1-line Worktree row inside a Project Nest:
 * - Uniform compact 1-line height across all states (Needs You / Ready / Running / Standby)
 * - Status-ringed dot + subtle surface tint for instant visual state recognition
 * - Zero noisy hover button bar: only 1-click Approve (when waiting) + calm overflow menu
 */
export const RadarWorktreeRow = React.memo(function RadarWorktreeRow({
  project,
  worktree,
  sessions,
  isDragging = false,
  isDropTarget = false,
  onStartDrag,
  shouldSuppressClick,
  showProjectBadge = false,
  unreorderable = false,
}: RadarWorktreeRowProps) {
  const normWtPath = normalizePath(worktree.path);
  const cardKey = `wt::${project.id}::${normWtPath}`;
  const session = sessions[0] ?? null;

  const isSelected = useUiStore((s) => s.selectedCardKey === cardKey);
  const bulkSelectMode = useUiStore((s) => s.radarBulkSelectMode);
  const isBulkChecked = useUiStore((s) =>
    Boolean(s.radarSelectedWorktreeKeys[cardKey])
  );
  const toggleRadarBulkWorktree = useUiStore((s) => s.toggleRadarBulkWorktree);
  const isGrabSource = useUiStore(
    (s) => s.cardGrabState?.sourceKey === cardKey
  );
  const isGrabTarget = useUiStore(
    (s) =>
      s.cardGrabState?.targetKey === cardKey &&
      s.cardGrabState?.sourceKey !== cardKey
  );
  const isAttached = useUiStore((s) =>
    Boolean(
      s.attachedAddress &&
        sessions.some((item) => item.address === s.attachedAddress)
    )
  );
  const rememberedAddr = useUiStore(
    (s) => s.lastSessionByCardKey[cardKey] ?? null
  );
  const isExiting = useUiStore((s) =>
    Boolean(s.exitingWorktreePaths[normWtPath])
  );
  const isRecentlyAdded = useUiStore((s) =>
    Boolean(s.recentlyAddedWorktrees[normWtPath])
  );
  const [ackFlash, setAckFlash] = useState(false);
  const ackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (ackTimerRef.current !== null) clearTimeout(ackTimerRef.current);
    };
  }, []);

  const cardMeta = useAppStore((s) => s.worktreeMeta[normWtPath]);
  const myOpenPr = useAppStore((s) => {
    if (worktree.is_main || !worktree.branch) return undefined;
    return s.myOpenPrByProjectBranch[`${project.id}::${worktree.branch}`];
  });

  const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
  const detachToEmptyDrawer = useUiStore((s) => s.detachToEmptyDrawer);
  const rememberCardSession = useUiStore((s) => s.rememberCardSession);
  const setContextMenu = useUiStore((s) => s.setContextMenu);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);
  const showToast = useUiStore((s) => s.showToast);

  const attachTarget = pickPreferredWorktreeSession(sessions, rememberedAddr);
  const isTargetLive = attachTarget?.terminal.state === "live";
  const isLive = session?.terminal.state === "live";

  const bucket = session?.bucket ?? "idle";
  const isStandby = !session || bucket === "idle";
  const isNeedsYou = bucket === "needs_you";
  const isReady = bucket === "ready";
  const isRunning = bucket === "running";
  const canQuickApprove = Boolean(
    session && isLive && isPermissionApprovalPending(session.terminal)
  );

  const displayName = cardMeta?.display_name?.trim() || "";
  const branchText = worktree.branch || "(detached)";
  const titleText = displayName || branchText;
  const showMyPrPrefix = Boolean(
    myOpenPr &&
      !showProjectBadge &&
      !isAutoReviewWorktreePath(worktree.path) &&
      !titleText.startsWith(`#${myOpenPr.pr_number}`) &&
      !/^PR\s*#?\d+/i.test(titleText)
  );

  const openOrLaunch = async () => {
    setSelectedCardKey(cardKey);
    if (attachTarget && isTargetLive) {
      setSelectedAddress(attachTarget.address);
      setAttachedAddress(attachTarget.address);
      rememberCardSession(cardKey, attachTarget.address);
      requestTerminalFocus();
      return;
    }
    try {
      const defaultCmd = project.default_agent || "agy";
      const argv = defaultCmd.split(/\s+/).filter(Boolean);
      const addr = await launchSession({
        project_id: project.id,
        cwd: worktree.path,
        branch: worktree.branch,
        argv,
        name: `${project.name}-${worktree.branch || "main"}`,
        autonomous: true,
      });
      useAppStore.getState().recordLastAgent(normWtPath, argv);
      if (addr) {
        setSelectedAddress(addr);
        setAttachedAddress(addr);
        rememberCardSession(cardKey, addr);
        requestTerminalFocus();
      }
    } catch (err) {
      showToast(`AI 시작 실패: ${String(err)}`, "error");
    }
  };

  const openMenuAt = (x: number, y: number) => {
    setSelectedCardKey(cardKey);
    setSelectedAddress(attachTarget?.address ?? session?.address ?? null);
    setContextMenu({
      x,
      y,
      cardKey,
      project,
      worktree,
      sessions,
    });
  };

  const dotColor = isNeedsYou
    ? "var(--action-fg)"
    : isReady
    ? "var(--ready-fg)"
    : isRunning
    ? "var(--run-fg)"
    : "var(--text-faint)";

  const showSwapTargetHighlight =
    (isDropTarget && !isDragging) || isGrabTarget;

  const rowStyle: React.CSSProperties = (() => {
    let background = isSelected ? "var(--card-hover-bg)" : "var(--card-bg)";
    let border = isSelected
      ? "1.5px solid var(--accent-border)"
      : "1px solid var(--card-border)";
    let borderLeft: string | undefined;

    if (isNeedsYou) {
      background = "var(--action-bg)";
      border = isSelected
        ? "1.5px solid var(--action-fg)"
        : "1.5px solid var(--action-border)";
      borderLeft = "3px solid var(--action-fg)";
    } else if (isReady) {
      background = "var(--ready-bg)";
      border = isSelected
        ? "1.5px solid var(--ready-fg)"
        : "1.5px solid var(--ready-border)";
      borderLeft = "3px solid var(--ready-fg)";
    } else if (isRunning) {
      background = isSelected ? "var(--run-bg)" : "var(--card-bg)";
      border = isSelected
        ? "1.5px solid var(--run-fg)"
        : "1px solid var(--run-border)";
    } else if (isStandby) {
      background = isSelected ? "var(--card-bg)" : "var(--card-idle-bg)";
      border = isSelected
        ? "1.5px solid var(--accent-border)"
        : "1px solid transparent";
    }

    if (isGrabSource) {
      border = "1.5px dashed var(--accent)";
      borderLeft = undefined;
    } else if (showSwapTargetHighlight) {
      border = "1.5px solid var(--accent)";
      borderLeft = undefined;
    }

    return {
      background,
      border,
      ...(borderLeft ? { borderLeft } : {}),
      opacity: isDragging ? 0.45 : isGrabSource ? 0.72 : 1,
      boxShadow: showSwapTargetHighlight
        ? "0 0 0 2px var(--accent)"
        : isSelected
        ? "0 6px 18px -8px rgba(0, 0, 0, 0.45)"
        : undefined,
    };
  })();

  return (
    <div
      className="jjdr-wt-exit-wrap min-w-0"
      data-exiting={isExiting ? "true" : undefined}
    >
      <div className="jjdr-wt-exit-inner min-w-0">
    <div
      data-jjdr-card={cardKey}
      data-reorder-id={normWtPath}
      data-jjdr-unreorderable={worktree.is_main || unreorderable ? "true" : undefined}
      data-jjdr-session-addr={attachTarget?.address ?? session?.address ?? ""}
      data-jjdr-project-id={project.id}
      data-jjdr-worktree-path={worktree.path}
      data-jjdr-branch={worktree.branch}
      onPointerDown={
        onStartDrag ? (e) => onStartDrag(normWtPath, e) : undefined
      }
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openMenuAt(e.clientX, e.clientY);
      }}
      onClick={(e) => {
        if (shouldSuppressClick?.()) return;
        if (bulkSelectMode) {
          if (!worktree.is_main) {
            toggleRadarBulkWorktree(cardKey);
          }
          return;
        }
        setSelectedCardKey(cardKey);
        setSelectedAddress(attachTarget?.address ?? session?.address ?? null);
        e.currentTarget.scrollIntoView({
          block: "nearest",
          behavior: "smooth",
        });
        const { terminalDrawerOpen, attachedAddress } = useUiStore.getState();
        if (terminalDrawerOpen || attachedAddress) {
          if (attachTarget && isTargetLive) {
            setAttachedAddress(attachTarget.address);
            rememberCardSession(cardKey, attachTarget.address);
          } else {
            detachToEmptyDrawer();
          }
        }
      }}
      onDoubleClick={() => {
        if (shouldSuppressClick?.()) return;
        void openOrLaunch();
      }}
      style={rowStyle}
      className={`group relative rounded-[12px] px-3 py-2 cursor-pointer select-none transition-colors min-w-0 ${
        isExiting ? "jjdr-wt-exit" : ""
      } ${isRecentlyAdded ? "jjdr-wt-new-enter" : ""} ${
        ackFlash ? "jjdr-ack-sweep" : ""
      }`}
    >
      {(isGrabSource || showSwapTargetHighlight) && (
        <span
          className="pointer-events-none absolute -top-2 right-3 z-10 px-2 py-0.5 rounded-full text-[10px] font-bold shadow-sm"
          style={{
            background: "var(--accent)",
            color: "#ffffff",
          }}
        >
          {isGrabSource ? "이동 중" : "⇄ 교환"}
        </span>
      )}

      {/* Single-line Row: Status Ring Dot + Name + Clean Right Status/Metric */}
      <div className="flex items-center justify-between gap-2.5 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {bulkSelectMode && (
            <input
              type="checkbox"
              checked={isBulkChecked}
              disabled={worktree.is_main}
              onChange={() => {
                if (!worktree.is_main) toggleRadarBulkWorktree(cardKey);
              }}
              onClick={(e) => e.stopPropagation()}
              title={worktree.is_main ? "ROOT 저장소는 삭제할 수 없습니다" : "삭제 대상 선택"}
              className="w-3.5 h-3.5 shrink-0 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
            />
          )}
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              isNeedsYou || isReady || isRunning ? "jjdr-dot-pulse" : ""
            }`}
            style={{
              backgroundColor: dotColor,
              opacity: isStandby ? 0.4 : 1,
              boxShadow: isNeedsYou
                ? "0 0 0 3px var(--action-soft)"
                : isReady
                ? "0 0 0 3px var(--ready-soft)"
                : isRunning
                ? "0 0 0 3px var(--run-soft)"
                : undefined,
            }}
          />

          {worktree.is_main && (
            <Home
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
              aria-label="Project Root"
            />
          )}

          {showProjectBadge && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold shrink-0 max-w-[96px] truncate"
              style={{
                background: "var(--pill-bg)",
                border: "1px solid var(--pill-border)",
                color: "var(--text-secondary)",
              }}
              title={project.name}
            >
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: project.color }}
              />
              <span className="truncate">{project.name}</span>
            </span>
          )}

          {showMyPrPrefix && myOpenPr && (
            <span
              className="shrink-0 px-1.5 py-0.2 rounded-full text-[11px] font-mono-code font-extrabold"
              style={{
                background: "var(--accent-soft)",
                border: "1px solid var(--accent-border)",
                color: "var(--accent)",
              }}
              title={`내 PR #${myOpenPr.pr_number}${myOpenPr.pr_title ? ` · ${myOpenPr.pr_title}` : ""}`}
            >
              #{myOpenPr.pr_number}
            </span>
          )}

          <span
            className="text-[14px] font-bold tracking-tight truncate"
            title={
              displayName ? `${displayName} (${branchText})` : branchText
            }
            style={{
              color:
                isStandby && !isSelected
                  ? "var(--text-secondary)"
                  : "var(--text-primary)",
            }}
          >
            {titleText}
          </span>

          {isRecentlyAdded && (
            <span
              className="px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-code font-extrabold tracking-wider shrink-0"
              style={{
                background: "var(--accent-soft)",
                border: "1px solid var(--accent-border)",
                color: "var(--accent)",
              }}
              title="방금 생성된 Worktree"
            >
              NEW
            </span>
          )}

          {isRunning && (
            <span
              className="jjdr-run-spinner shrink-0"
              title="작업 실행 중"
              aria-label="Running"
            />
          )}

          {isRunning && session && (() => {
            const digest =
              session.liveDigest !== undefined
                ? session.liveDigest
                : extractLiveActivityDigest(
                    session.previewLines,
                    session.terminal.status?.msg
                  );
            return digest ? (
              <span
                className="text-[11px] font-mono-code truncate min-w-0 max-w-[160px] opacity-70"
                style={{ color: "var(--text-muted)" }}
                title={digest}
              >
                {digest}
              </span>
            ) : null;
          })()}

          {worktree.is_merged && (
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ background: "var(--ready-fg)", opacity: 0.7 }}
              title="머지 완료됨 — 정리 가능"
            />
          )}
        </div>

        {/* Right Side: Approve CTA OR Agent+Elapsed + Subtle Overflow Menu */}
        <div
          onClick={(e) => e.stopPropagation()}
          data-no-drag="true"
          className="flex items-center gap-1.5 shrink-0"
        >
          {canQuickApprove && session ? (
            <button
              type="button"
              onClick={() => void approveTerminal(session.address)}
              title={
                session.terminal.status?.msg
                  ? `승인 (Enter) · ${session.terminal.status.msg}`
                  : "승인 (Enter)"
              }
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold cursor-pointer transition-opacity hover:opacity-90"
              style={{
                background: "var(--action-fg)",
                color: "#ffffff",
              }}
            >
              <Check className="w-3.5 h-3.5" />
              <span>승인</span>
            </button>
          ) : isNeedsYou && session ? (
            <button
              type="button"
              onClick={() => void openOrLaunch()}
              title={
                session.terminal.status?.msg
                  ? `Ctrl+N 점프 대상 · ${session.terminal.status.msg}`
                  : "확인이 필요한 작업 (Ctrl+N 점프 대상)"
              }
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-extrabold cursor-pointer transition-opacity hover:opacity-90"
              style={{
                background: "var(--action-fg)",
                color: "#ffffff",
              }}
            >
              <span>
                {session.terminal.status?.state === "error"
                  ? "오류"
                  : session.terminal.status?.kind === "question"
                  ? "질문"
                  : "확인"}
              </span>
            </button>
          ) : isReady && session ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setAckFlash(true);
                if (ackTimerRef.current !== null) clearTimeout(ackTimerRef.current);
                ackTimerRef.current = setTimeout(() => {
                  ackTimerRef.current = null;
                  setAckFlash(false);
                }, 280);
                acknowledgeReadySession(session, {
                  showFeedbackToast: true,
                  toastLabel: titleText,
                });
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              title={`완료 확인 (Zen 도장 찍기와 동일하게 처리) · ${session.agentLabel} · ${formatElapsed(
                session.elapsedMs
              )}`}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-extrabold cursor-pointer transition-opacity hover:opacity-90"
              style={{
                background: "var(--ready-fg)",
                color: "#091712",
              }}
            >
              <Check className="w-3.5 h-3.5" />
              <span>완료</span>
            </button>
          ) : session ? (
            <span
              className="text-xs font-mono-code tabular-nums"
              style={{
                color: isRunning ? "var(--run-fg)" : "var(--text-muted)",
              }}
            >
              {session.agentLabel} · {formatElapsed(session.elapsedMs)}
            </span>
          ) : null}

          {isAttached && (
            <Terminal
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
          )}

          <button
            type="button"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              openMenuAt(rect.left, rect.bottom + 4);
            }}
            title="메뉴 열기 (우클릭 / Alt+Enter)"
            className={`p-1 rounded-full hover:bg-black/15 transition-opacity cursor-pointer ${
              isSelected
                ? "opacity-75 hover:opacity-100"
                : "opacity-0 group-hover:opacity-80 hover:!opacity-100"
            }`}
            style={{ color: "var(--text-secondary)" }}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
      </div>
    </div>
  );
});
