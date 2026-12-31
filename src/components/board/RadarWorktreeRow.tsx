import React, { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  Check,
  Home,
  MoreHorizontal,
  Terminal,
} from "lucide-react";
import type {
  AutoReviewJob,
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
import { extractLiveActivityDetail } from "../../utils/liveDigest";
import { LiveDigestLine } from "../shared/LiveDigestLine";
import {
  approveTerminal,
  cancelAutoReviewJob,
  launchSession,
  listProjectWorktrees,
  teardownWorktree,
} from "../../services/tauriBridge";
import { acknowledgeReadySession } from "../../utils/sessionAck";
import {
  resolveAutoReviewRowStatus,
  type AutoReviewRowStatus,
} from "../../utils/radarAutoReview";
import { getAutoReviewPillStyle } from "../../utils/radarRowHelpers";
import { FlowStageChip } from "../flow/FlowStageChip";
import { tryOpenFlowWorkspaceForWorktree } from "../../utils/flowWorkspace";
import { resolveWorktreeDisplay } from "../../utils/worktreeDisplay";
import {
  resolveWorktreePrBadge,
  selectWorktreeMatchedOpenPr,
} from "../../utils/worktreePrBadge";
import { normalizePrNumber } from "../../utils/missionDetector";
import {
  getWorktreeReviewTonePalette,
  resolveWorktreeOutgoingReviewStatus,
  selectCanonicalWorktreeAuthoredReview,
} from "../../utils/worktreeReviewStatus";
import { usePrBadgePopoverStore } from "../../store/prBadgePopoverStore";
import { releaseWorktreeLaunch, tryAcquireWorktreeLaunch } from "../../utils/shortcutActions";
import { findLiveTerminalForWorktree, resolveWorktreeLaunchArgv } from "../../utils/worktreeLaunchGuard";
import { buildRadarSelectionPatch, resolveRadarCardLiveAddress } from "../../utils/radarTerminalPolicy";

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
  autoReviewJob?: AutoReviewJob | null;
}

function renderAutoReviewStatusPill(status: AutoReviewRowStatus) {
  const palette = getAutoReviewPillStyle(status.tone);
  return (
    <span
      title={status.tooltip}
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold shrink-0"
      style={{
        background: palette.bg,
        border: palette.border,
        color: palette.fg,
      }}
    >
      {status.spinning && (
        <span className="jjdr-run-spinner shrink-0" aria-hidden="true" />
      )}
      <span>{status.label}</span>
    </span>
  );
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
  autoReviewJob = null,
}: RadarWorktreeRowProps) {
  const normWtPath = normalizePath(worktree.path);
  const cardKey = `wt::${project.id}::${normWtPath}`;
  const session = sessions[0] ?? null;

  const {
    isSelected,
    bulkSelectMode,
    isBulkChecked,
    isGrabSource,
    isGrabTarget,
    isAttached,
    rememberedAddr,
    isExiting,
    isRecentlyAdded,
  } = useUiStore(
    useShallow((s) => ({
      isSelected: s.selectedCardKey === cardKey,
      bulkSelectMode: s.radarBulkSelectMode,
      isBulkChecked: Boolean(s.radarSelectedWorktreeKeys[cardKey]),
      isGrabSource: s.cardGrabState?.sourceKey === cardKey,
      isGrabTarget:
        s.cardGrabState?.targetKey === cardKey &&
        s.cardGrabState?.sourceKey !== cardKey,
      isAttached: Boolean(
        s.attachedAddress &&
          sessions.some((item) => item.address === s.attachedAddress)
      ),
      rememberedAddr: s.lastSessionByCardKey[cardKey] ?? null,
      isExiting: Boolean(s.exitingWorktreePaths[normWtPath]),
      isRecentlyAdded: Boolean(s.recentlyAddedWorktrees[normWtPath]),
    }))
  );
  const [ackFlash, setAckFlash] = useState(false);
  const [cleaningOrphan, setCleaningOrphan] = useState(false);
  const ackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (ackTimerRef.current !== null) clearTimeout(ackTimerRef.current);
    };
  }, []);

  const cardMeta = useAppStore((s) => s.worktreeMeta[normWtPath]);
  const isAutoReviewAcking = useAppStore((s) =>
    Boolean(s.ackingAutoReviewPaths[normWtPath])
  );
  const matchedOpenPr = useAppStore((s) =>
    selectWorktreeMatchedOpenPr(
      worktree.is_main,
      project.id,
      worktree.branch,
      s.worktreeMeta[normWtPath],
      s.myOpenPrs,
      s.myOpenPrByProjectBranch
    )
  );
  const authoredReview = useAppStore((s) => {
    if (worktree.is_main || showProjectBadge || !s.settings.team?.enabled || s.settings.team?.track_outgoing_prs === false) {
      return null;
    }
    const meta = s.worktreeMeta[normWtPath];
    const manualPr = normalizePrNumber(meta?.pr_number);
    if (meta?.pr_badge_hidden && manualPr === null) return null;
    const liveOpenPr = selectWorktreeMatchedOpenPr(worktree.is_main, project.id, worktree.branch, meta, s.myOpenPrs, s.myOpenPrByProjectBranch);
    const exactPr = manualPr ?? normalizePrNumber(liveOpenPr?.pr_number);
    return selectCanonicalWorktreeAuthoredReview(s, {
      isMain: worktree.is_main, isAutoReview: showProjectBadge, project, branch: worktree.branch,
      prNumber: exactPr, prUrl: meta?.pr_url ?? liveOpenPr?.pr_url ?? null, expectedRepoUrl: liveOpenPr?.repo_url ?? null,
      prBadgeHidden: meta?.pr_badge_hidden, hasManualPr: manualPr !== null, exactPrNumber: exactPr,
    });
  });
  const reviewStatus = useMemo(() => resolveWorktreeOutgoingReviewStatus(authoredReview), [authoredReview]);

  const attachTarget = pickPreferredWorktreeSession(sessions, rememberedAddr);
  const isTargetLive = attachTarget?.terminal.state === "live";
  const isLive = session?.terminal.state === "live";
  const autoReviewStatus = showProjectBadge
    ? resolveAutoReviewRowStatus(autoReviewJob, isAutoReviewAcking, Boolean(isLive))
    : null;
  const isAutoReviewCleaning = Boolean(autoReviewStatus?.isCleaning);
  const canCleanupOrphanAutoReview =
    showProjectBadge &&
    ((autoReviewJob === null && !isLive) ||
      autoReviewJob?.cleanup_stage === "delete_failed");

  const bucket = session?.bucket ?? "idle";
  const isStandby = !session || bucket === "idle";
  const isNeedsYou = bucket === "needs_you";
  const isReady = bucket === "ready";
  const isRunning = bucket === "running";
  const canQuickApprove = Boolean(
    session && isLive && isPermissionApprovalPending(session.terminal)
  );

  const sessionBranchHint =
    attachTarget?.terminal.labels["jjdr.branch"] ??
    session?.terminal.labels["jjdr.branch"] ??
    null;
  const display = resolveWorktreeDisplay({
    worktree,
    displayName: cardMeta?.display_name,
    isAutoReview: showProjectBadge,
    autoReviewJob,
    sessionBranchHint,
  });
  const titleText = display.titleText;
  const prBadge = resolveWorktreePrBadge({
    isMain: worktree.is_main,
    worktreePath: worktree.path,
    titleText,
    cardMeta,
    matchedOpenPr,
    showProjectBadge,
  });
  const reviewPalette = reviewStatus
    ? getWorktreeReviewTonePalette(reviewStatus.tone)
    : null;

  const handleCleanupOrphanAutoReview = async (
    e: React.MouseEvent<HTMLButtonElement>
  ) => {
    e.stopPropagation();
    if (cleaningOrphan) return;
    setCleaningOrphan(true);
    const app = useAppStore.getState();
    const ui = useUiStore.getState();
    try {
      if (autoReviewJob?.request_id) {
        await cancelAutoReviewJob(autoReviewJob.request_id);
        ui.showToast("임시 자동 리뷰 Worktree 정리를 시작했습니다.", "info", 2200);
      } else {
        app.markWorktreeRemoving(project.id, normWtPath);
        await teardownWorktree({
          project_id: project.id,
          worktree_path: worktree.path,
          branch_name: worktree.branch || undefined,
          force: true,
          delete_branch: false,
          terminal_addresses: sessions.map((s) => s.address),
        });
        const latest = await listProjectWorktrees(project.id).catch(() => null);
        app.finishWorktreeRemoving(project.id, normWtPath, latest);
        ui.showToast("남아있던 임시 리뷰 Worktree를 정리했습니다.", "success", 2200);
      }
    } catch (err) {
      app.finishWorktreeRemoving(project.id, normWtPath, null);
      ui.showToast(`Worktree 정리 실패: ${String(err)}`, "error", 3200);
    } finally {
      setCleaningOrphan(false);
    }
  };

  const openOrLaunch = async () => {
    if (!showProjectBadge && tryOpenFlowWorkspaceForWorktree({ projectId: project.id, projectName: project.name, worktreePath: worktree.path, branch: worktree.branch, address: attachTarget?.address ?? session?.address ?? null })) {
      return;
    }
    const ui = useUiStore.getState();
    const app = useAppStore.getState();
    const liveAddr =
      (attachTarget && isTargetLive ? attachTarget.address : null) ??
      findLiveTerminalForWorktree(app.terminals, worktree.path, {
        projectId: project.id,
        preferredAddress: attachTarget?.address ?? session?.address ?? null,
      })?.address ??
      null;
    if (liveAddr) {
      ui.selectCardAndAttach({ cardKey, address: liveAddr, attach: true, remember: true, focusTerminal: true });
      return;
    }
    ui.setSelectedCardKey(cardKey);
    const lockKey = `${project.id}::${normWtPath}`;
    if (!tryAcquireWorktreeLaunch(lockKey)) return;
    try {
      const argv = resolveWorktreeLaunchArgv({
        worktreePath: worktree.path,
        projectDefaultAgent: project.default_agent,
        lastAgentByWorktree: app.lastAgentByWorktree,
      });
      const addr = await launchSession({
        project_id: project.id,
        cwd: worktree.path,
        branch: worktree.branch,
        argv,
        name: `${project.name}-${display.sessionNameBranch}`,
        autonomous: true,
      });
      useAppStore.getState().recordLastAgent(normWtPath, argv);
      if (addr) {
        useUiStore.getState().selectCardAndAttach({
          cardKey,
          address: addr,
          attach: true,
          remember: true,
          focusTerminal: true,
        });
      }
    } catch (err) {
      useUiStore.getState().showToast(`AI 시작 실패: ${String(err)}`, "error");
    } finally {
      releaseWorktreeLaunch(lockKey);
    }
  };

  const openMenuAt = (x: number, y: number) => {
    const ui = useUiStore.getState();
    ui.selectCardAndAttach({
      cardKey,
      address: attachTarget?.address ?? session?.address ?? null,
    });
    ui.setContextMenu({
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
      : "1.5px solid var(--card-border)";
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
        : "1.5px solid var(--run-border)";
    } else if (isStandby) {
      background = isSelected ? "var(--card-bg)" : "var(--card-idle-bg)";
      border = isSelected
        ? "1.5px solid var(--accent-border)"
        : "1.5px solid transparent";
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

  const rowEl = (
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
        const ui = useUiStore.getState();
        if (bulkSelectMode) {
          if (!worktree.is_main) {
            ui.toggleRadarBulkWorktree(cardKey);
          }
          return;
        }
        const liveAddr = resolveRadarCardLiveAddress({ preferredSession: attachTarget, fallbackSession: session, terminals: useAppStore.getState().terminals, worktreePath: worktree.path, projectId: project.id, preferredAddress: rememberedAddr });
        ui.selectCardAndAttach(buildRadarSelectionPatch({ cardKey, liveAddress: liveAddr, preferTerminal: true }));
        e.currentTarget.scrollIntoView({
          block: "nearest",
          behavior: "auto",
        });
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
                if (!worktree.is_main)
                  useUiStore.getState().toggleRadarBulkWorktree(cardKey);
              }}
              onClick={(e) => e.stopPropagation()}
              title={worktree.is_main ? "ROOT 저장소는 삭제할 수 없습니다" : "삭제 대상 선택"}
              className="w-3.5 h-3.5 shrink-0 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
            />
          )}
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              !isAutoReviewCleaning && (isNeedsYou || isReady || isRunning)
                ? "jjdr-dot-pulse"
                : ""
            }`}
            style={{
              backgroundColor: isAutoReviewCleaning
                ? autoReviewStatus?.tone === "action" || autoReviewStatus?.tone === "warn"
                  ? "var(--action-fg)"
                  : "var(--text-muted)"
                : dotColor,
              opacity: isStandby && !isAutoReviewCleaning ? 0.4 : 1,
              boxShadow: isAutoReviewCleaning
                ? undefined
                : isNeedsYou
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

          {prBadge && (
            <button
              type="button"
              data-no-drag="true"
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                usePrBadgePopoverStore.getState().open({
                  x: rect.left,
                  y: rect.bottom + 6,
                  projectId: project.id,
                  projectName: project.name,
                  worktreePath: worktree.path,
                  branch: worktree.branch,
                });
              }}
              className="inline-flex items-center gap-1 shrink-0 px-1.5 py-0.2 rounded-full text-[11px] font-mono-code font-extrabold cursor-pointer transition-opacity hover:opacity-80"
              style={
                reviewPalette
                  ? {
                      background: reviewPalette.bg,
                      border: `1px solid ${reviewPalette.border}`,
                      color: reviewPalette.fg,
                    }
                  : {
                      background: "var(--accent-soft)",
                      border: "1px solid var(--accent-border)",
                      color: "var(--accent)",
                    }
              }
              title={
                reviewStatus
                  ? `${prBadge.tooltip}\n${reviewStatus.tooltip}`
                  : prBadge.tooltip
              }
            >
              <span>#{prBadge.prNumber}</span>
              {reviewStatus && (
                <>
                  <span className="opacity-55">·</span>
                  <span className="font-sans text-[10px] font-bold tracking-tight">
                    {reviewStatus.compactChipLabel}
                  </span>
                </>
              )}
            </button>
          )}

          {!prBadge && reviewStatus && reviewPalette && (
            <button
              type="button"
              data-no-drag="true"
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                usePrBadgePopoverStore.getState().open({
                  x: rect.left,
                  y: rect.bottom + 6,
                  projectId: project.id,
                  projectName: project.name,
                  worktreePath: worktree.path,
                  branch: worktree.branch,
                });
              }}
              className="inline-flex items-center shrink-0 px-1.5 py-0.2 rounded-full text-[10px] font-bold tracking-tight cursor-pointer transition-opacity hover:opacity-80"
              style={{
                background: reviewPalette.bg,
                border: `1px solid ${reviewPalette.border}`,
                color: reviewPalette.fg,
              }}
              title={`${reviewStatus.tooltip} (PR #${reviewStatus.prNumber} · 클릭하여 설정)`}
            >
              {reviewStatus.shortLabel}
            </button>
          )}

          <span
            className="text-[14px] font-bold tracking-tight truncate"
            title={display.tooltipText}
            style={{
              color:
                isStandby && !isSelected
                  ? "var(--text-secondary)"
                  : "var(--text-primary)",
            }}
          >
            {titleText}
          </span>

          {display.isRebasing && (
            <span
              className="px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-code font-bold shrink-0"
              style={{
                background: "var(--run-soft)",
                border: "1px solid var(--run-border)",
                color: "var(--run-fg)",
              }}
              title={`Git Rebase 진행 중 (${worktree.rebase_branch})`}
            >
              rebase
            </span>
          )}

          {display.isUnexpectedDetached && (
            <button
              type="button"
              data-no-drag="true"
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                useUiStore.getState().setEditWorktreeTarget({
                  projectId: project.id,
                  worktreePath: worktree.path,
                  branch: worktree.branch,
                  isMain: worktree.is_main,
                  isDetached: worktree.is_detached,
                  headSha: worktree.head,
                  rebaseBranch: worktree.rebase_branch ?? null,
                  sessionBranchHint,
                  focusBranchRecovery: true,
                });
              }}
              className="px-1.5 py-0.2 rounded-full text-[10px] font-bold shrink-0 cursor-pointer transition-opacity hover:opacity-85"
              style={{
                background: "var(--warn-soft)",
                border: "1px solid var(--warn-border)",
                color: "var(--warn-fg)",
              }}
              title={`HEAD가 브랜치에서 분리되었습니다${
                display.shortSha ? ` (@${display.shortSha})` : ""
              } — 클릭하여 브랜치 복구/생성`}
            >
              HEAD 분리
            </button>
          )}

          {!showProjectBadge && (
            <FlowStageChip
              projectId={project.id}
              projectName={project.name}
              worktreePath={worktree.path}
              branch={worktree.branch}
              sessionAddress={session?.address ?? null}
              omitPrPrefix={Boolean(prBadge)}
              hideSpinner
            />
          )}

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
            const fallbackDetail =
              session.liveDigest !== undefined
                ? null
                : extractLiveActivityDetail(
                    session.previewLines,
                    session.terminal.status?.msg
                  );
            const digest =
              session.liveDigest !== undefined
                ? session.liveDigest
                : fallbackDetail?.digest ?? null;
            const stage =
              session.liveDigest !== undefined
                ? session.liveDigestStage ?? null
                : fallbackDetail?.stage ?? null;
            return digest ? (
              <span
                className="inline-flex items-center min-w-0 max-w-[190px] opacity-80"
                style={{ color: "var(--text-muted)" }}
              >
                <LiveDigestLine
                  digest={digest}
                  stage={stage}
                  textClassName="text-[11px] font-mono-code"
                />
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
          data-no-drag="true"
          className="flex items-center gap-1.5 shrink-0"
        >
          {autoReviewStatus && isAutoReviewCleaning ? (
            <>
              {renderAutoReviewStatusPill(autoReviewStatus)}
              {canCleanupOrphanAutoReview && (
                <button
                  type="button"
                  disabled={cleaningOrphan}
                  onClick={(e) => void handleCleanupOrphanAutoReview(e)}
                  title="임시 자동 리뷰 Worktree 즉시 정리"
                  className="px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-50"
                  style={{
                    background: "var(--action-fg)",
                    color: "#ffffff",
                  }}
                >
                  {cleaningOrphan ? "정리 중" : "정리"}
                </button>
              )}
            </>
          ) : canQuickApprove && session ? (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); void approveTerminal(session.address); }}
              onDoubleClick={(e) => e.stopPropagation()}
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
              onClick={(e) => { e.stopPropagation(); void openOrLaunch(); }}
              onDoubleClick={(e) => e.stopPropagation()}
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
          ) : autoReviewStatus && autoReviewStatus.tone === "action" ? (
            renderAutoReviewStatusPill(autoReviewStatus)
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
          ) : autoReviewStatus ? (
            <>
              {renderAutoReviewStatusPill(autoReviewStatus)}
              {canCleanupOrphanAutoReview && (
                <button
                  type="button"
                  disabled={cleaningOrphan}
                  onClick={(e) => void handleCleanupOrphanAutoReview(e)}
                  title="남아있는 임시 자동 리뷰 Worktree 즉시 정리"
                  className="px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-50"
                  style={{
                    background: "var(--pill-bg)",
                    border: "1px solid var(--pill-border)",
                    color: "var(--text-primary)",
                  }}
                >
                  {cleaningOrphan ? "정리 중" : "정리"}
                </button>
              )}
            </>
          ) : null}

          {isAttached && (
            <Terminal
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
          )}

          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); openMenuAt(r.left, r.bottom + 4); }}
            onDoubleClick={(e) => e.stopPropagation()}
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
  );

  if (!isExiting) return rowEl;
  return (
    <div className="jjdr-wt-exit-wrap min-w-0" data-exiting="true">
      <div className="jjdr-wt-exit-inner min-w-0">{rowEl}</div>
    </div>
  );
});
