import React from "react";
import { Check, Home, MoreHorizontal, Terminal } from "lucide-react";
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
import { launchSession, sendTerminalKeys } from "../../services/tauriBridge";

interface RadarWorktreeRowProps {
  project: ProjectConfig;
  worktree: WorktreeInfo;
  sessions: EnrichedSession[];
  isDragging?: boolean;
  isDropTarget?: boolean;
  onStartDrag?: (id: string, e: React.PointerEvent<HTMLElement>) => void;
  shouldSuppressClick?: () => boolean;
}

/**
 * High-legibility calm Worktree row inside a Project Nest:
 * - Big bold title (14.5px), bold 10px status dot, generous padding
 * - Line 2 shown ONLY for Needs You / Ready so Running & Standby stay visually quiet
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
}: RadarWorktreeRowProps) {
  const normWtPath = normalizePath(worktree.path);
  const cardKey = `wt::${project.id}::${normWtPath}`;
  const session = sessions[0] ?? null;

  const isSelected = useUiStore((s) => s.selectedCardKey === cardKey);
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

  const cardMeta = useAppStore((s) => s.worktreeMeta[normWtPath]);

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

  // Calm summary shown ONLY for Needs You / Ready
  const calmDigest = (() => {
    if (!session || (!isNeedsYou && !isReady)) return "";
    if (session.terminal.status?.msg) return session.terminal.status.msg;
    if (session.previewLines.length > 0) {
      return session.previewLines[session.previewLines.length - 1];
    }
    return isNeedsYou ? "확인이 필요합니다" : "작업 완료 · 확인 대기";
  })();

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

    if (isNeedsYou) {
      background = "var(--action-bg)";
      border = isSelected
        ? "1.5px solid var(--action-fg)"
        : "1px solid var(--action-border)";
    } else if (isReady) {
      background = "var(--ready-bg)";
      border = isSelected
        ? "1.5px solid var(--ready-fg)"
        : "1px solid var(--ready-border)";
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
    } else if (showSwapTargetHighlight) {
      border = "1.5px solid var(--accent)";
    }

    return {
      background,
      border,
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
      data-jjdr-card={cardKey}
      data-reorder-id={normWtPath}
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
      className="group relative rounded-[14px] px-3.5 py-2.5 cursor-pointer select-none transition-colors min-w-0"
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

      {/* Primary Row: Large Status Dot + Big Bold Name + Clean Right Metric / Approve */}
      <div className="flex items-center justify-between gap-2.5 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              isNeedsYou || isRunning ? "jjdr-dot-pulse" : ""
            }`}
            style={{
              backgroundColor: dotColor,
              opacity: isStandby ? 0.45 : 1,
            }}
          />

          {worktree.is_main && (
            <Home
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
              aria-label="Project Root"
            />
          )}

          <span
            className="text-[14.5px] font-bold tracking-tight truncate"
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
              onClick={() => void sendTerminalKeys(session.address, ["enter"])}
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

      {/* Line 2: Calm single-line reason shown ONLY when Needs You or Ready */}
      {calmDigest && (
        <p
          className="mt-1.5 pl-5 text-[12.5px] leading-snug truncate"
          style={{
            color: isNeedsYou
              ? "var(--text-primary)"
              : "var(--text-secondary)",
          }}
        >
          {calmDigest}
        </p>
      )}
    </div>
  );
});
