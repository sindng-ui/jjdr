import React, { useCallback, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  FileDiff,
  FolderOpen,
  GitBranch,
  Pencil,
  Play,
  Plus,
  Rows2,
  Terminal,
  Trash2,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  useActiveAppStore,
  useActiveAppStoreShallow,
  useActiveUiStoreShallow,
} from "../../hooks/useActiveStoreValue";
import { QuickReplyBar } from "../shared/QuickReplyBar";
import {
  isPermissionApprovalPending,
  normalizePath,
} from "../../workers/dashboardLogic";
import {
  countWorktreeLiveShells,
  isPlainShellSession,
  MAX_SHELLS_PER_WORKTREE,
  pickPreferredWorktreeSession,
} from "../../utils/worktreeSessions";
import { formatElapsed } from "../../utils/format";
import {
  approveTerminal,
  launchSession,
  openInExplorer,
} from "../../services/tauriBridge";
import { acknowledgeReadySession } from "../../utils/sessionAck";
import { normalizePrNumber } from "../../utils/missionDetector";
import { selectWorktreeMatchedOpenPr } from "../../utils/worktreePrBadge";
import { selectCanonicalWorktreeAuthoredReview } from "../../utils/worktreeReviewStatus";
import { AuthorReviewStatusBar } from "../team/AuthorReviewStatusBar";
import {
  RadarExternalGlance,
  RadarFleetOverview,
  type MergedWorktreeCandidate,
} from "./RadarFleetGlance";
import { DetachedWorktreeBanner } from "./DetachedWorktreeBanner";
import { FlowGlanceStrip } from "../flow/FlowGlanceStrip";
import { isAutoReviewWorktreePath } from "../../utils/radarAutoReview";
import { resolveWorktreeDisplay } from "../../utils/worktreeDisplay";
import { findLiveTerminalForWorktree, resolveWorktreeLaunchArgv, resolveWorktreeLaunchLabel } from "../../utils/worktreeLaunchGuard";

import type { EnrichedSession, ProjectConfig, WorktreeInfo } from "../../types/domain";

const EMPTY_MERGED_SIGS: string[] = [];
const EMPTY_PREVIEW_LINES: string[] = [];
const glanceMergedSigsCache = new WeakMap<object, string[]>();

interface ResolvedWorktreeEntry {
  key: string;
  normPath: string;
  project: ProjectConfig;
  worktree: WorktreeInfo;
  sessions: EnrichedSession[];
}

const worktreeLookupCache = new WeakMap<
  object,
  Map<string, ResolvedWorktreeEntry>
>();

function getWorktreeLookupMap(
  token: object,
  matrixLanes: ReturnType<typeof useAppStore.getState>["computed"]["matrixLanes"]
): Map<string, ResolvedWorktreeEntry> {
  let map = worktreeLookupCache.get(token);
  if (!map) {
    map = new Map();
    for (const lane of matrixLanes) {
      for (const cell of lane.cells) {
        const normPath = normalizePath(cell.worktree.path);
        const key = `wt::${lane.project.id}::${normPath}`;
        map.set(key, {
          key,
          normPath,
          project: lane.project,
          worktree: cell.worktree,
          sessions: cell.sessions,
        });
      }
    }
    worktreeLookupCache.set(token, map);
  }
  return map;
}

interface RadarGlanceStageProps {
  isActive?: boolean;
}

/**
 * 0ms Right-Side Quick Glance Stage (zero xterm DOM nodes):
 * displays big, high-contrast status, live preview snippet, and one-click actions
 * (including 1-click AI + Shell vertical split launch) as the user moves across worktrees.
 */
export const RadarGlanceStage = React.memo(function RadarGlanceStage({
  isActive = true,
}: RadarGlanceStageProps) {
  const { selectedCardKey, rememberedSessionAddr } = useActiveUiStoreShallow(
    isActive,
    (s) => ({
      selectedCardKey: s.selectedCardKey,
      rememberedSessionAddr: s.selectedCardKey
        ? s.lastSessionByCardKey[s.selectedCardKey] ?? null
        : null,
    })
  );

  const showOverlap = useActiveAppStore(isActive, (s) => s.settings.show_merge_overlap);

  // O(1) lookup via `computedStructureToken`-keyed WeakMap so `j`/`k` and store ticks skip O(P*W) scans.
  const resolvedWorktree = useActiveAppStore(isActive, (s) => {
    if (!selectedCardKey || !selectedCardKey.startsWith("wt::")) return null;
    return getWorktreeLookupMap(s.computedStructureToken, s.computed.matrixLanes).get(selectedCardKey) ?? null;
  });

  const activeNormPath = resolvedWorktree?.normPath ?? null;
  const cardMeta = useActiveAppStore(isActive, (s) => (activeNormPath ? s.worktreeMeta[activeNormPath] : undefined));
  const lastWorktreeAgent = useActiveAppStore(isActive, (s) => (activeNormPath ? s.lastAgentByWorktree[activeNormPath] : undefined));
  const autoReviewJob = useActiveAppStore(isActive, (s) => (activeNormPath ? s.autoReviewJobsByWorktree[activeNormPath] ?? null : null));
  const isAutoReviewWt = Boolean(autoReviewJob) || (activeNormPath ? isAutoReviewWorktreePath(activeNormPath) : false);
  const authoredReview = useActiveAppStore(isActive, (s) => {
    if (
      !resolvedWorktree ||
      isAutoReviewWt ||
      !s.settings.team?.enabled ||
      s.settings.team?.track_outgoing_prs === false
    ) {
      return null;
    }
    const meta = s.worktreeMeta[resolvedWorktree.normPath];
    const manualPr = normalizePrNumber(meta?.pr_number);
    if (meta?.pr_badge_hidden && manualPr === null) return null;
    const liveMatchedOpenPr = selectWorktreeMatchedOpenPr(
      resolvedWorktree.worktree.is_main,
      resolvedWorktree.project.id,
      resolvedWorktree.worktree.branch,
      meta,
      s.myOpenPrs,
      s.myOpenPrByProjectBranch
    );
    const exactPr = manualPr ?? normalizePrNumber(liveMatchedOpenPr?.pr_number);
    return selectCanonicalWorktreeAuthoredReview(s, {
      isMain: resolvedWorktree.worktree.is_main,
      isAutoReview: isAutoReviewWt,
      project: resolvedWorktree.project,
      branch: resolvedWorktree.worktree.branch,
      prNumber: exactPr,
      prUrl: meta?.pr_url ?? liveMatchedOpenPr?.pr_url ?? null,
      expectedRepoUrl: liveMatchedOpenPr?.repo_url ?? null,
      prBadgeHidden: meta?.pr_badge_hidden,
      hasManualPr: manualPr !== null,
      exactPrNumber: exactPr,
    });
  });

  const resolvedExternal = useActiveAppStore(isActive, (s) => {
    if (!selectedCardKey || !selectedCardKey.startsWith("ext::")) return null;
    const addr = selectedCardKey.slice(5);
    return s.computed.unassignedSessions.find((item) => item.address === addr) ?? null;
  });

  // Return primitive signature strings with WeakMap cache on `computedStructureToken`
  // so 30ms applyBatch & 280ms preview ticks hit 100% O(1) cache.
  const mergedWorktreeSigs = useActiveAppStoreShallow(isActive, (s) => {
    if (resolvedWorktree || resolvedExternal) return EMPTY_MERGED_SIGS;
    const cached = glanceMergedSigsCache.get(s.computedStructureToken);
    if (cached) return cached;
    const sigs: string[] = [];
    for (const lane of s.computed.matrixLanes) {
      for (const cell of lane.cells) {
        if (cell.worktree.is_merged && !cell.worktree.is_main) {
          const addrs = cell.sessions.map((item) => item.address).join(",");
          sigs.push(
            `${lane.project.id}\0${lane.project.name}\0${lane.project.color}\0${cell.worktree.path}\0${cell.worktree.branch || "(detached)"}\0${cell.worktree.dirty_count}\0${addrs}`
          );
        }
      }
    }
    const finalSigs = sigs.length === 0 ? EMPTY_MERGED_SIGS : sigs;
    glanceMergedSigsCache.set(s.computedStructureToken, finalSigs);
    return finalSigs;
  });

  const mergedWorktrees = useMemo<MergedWorktreeCandidate[]>(() => {
    return mergedWorktreeSigs.map((sig) => {
      const [
        projectId,
        projectName,
        projectColor,
        worktreePath,
        branch,
        dirtyStr,
        addrsStr,
      ] = sig.split("\0");
      return {
        projectId,
        projectName,
        projectColor,
        worktreePath,
        branch,
        dirtyCount: Number(dirtyStr),
        terminalAddresses: addrsStr ? addrsStr.split(",") : [],
      };
    });
  }, [mergedWorktreeSigs]);

  const [busyAction, setBusyAction] = useState(false);

  const openSessionInTerminal = useCallback((cardKey: string, addr: string) => {
    useUiStore.getState().selectCardAndAttach({
      cardKey,
      address: addr,
      attach: true,
      remember: true,
      focusTerminal: true,
    });
  }, []);

  const activeCardKeyForReply = resolvedWorktree?.key ?? "";
  const preferredPrimary = useMemo(
    () =>
      resolvedWorktree
        ? pickPreferredWorktreeSession(
            resolvedWorktree.sessions,
            rememberedSessionAddr
          )
        : null,
    [resolvedWorktree, rememberedSessionAddr]
  );
  const liveSessions = useMemo(
    () =>
      resolvedWorktree
        ? resolvedWorktree.sessions.filter((s) => s.terminal.state === "live")
        : [],
    [resolvedWorktree]
  );
  const previewLines = useMemo(
    () =>
      preferredPrimary && preferredPrimary.previewLines.length > 0
        ? preferredPrimary.previewLines.slice(-8)
        : EMPTY_PREVIEW_LINES,
    [preferredPrimary]
  );
  const activePrimaryAddrForReply = preferredPrimary?.address ?? "";

  const handleOpenQuickReplyTerminal = useCallback(() => {
    if (!activeCardKeyForReply || !activePrimaryAddrForReply) return;
    openSessionInTerminal(activeCardKeyForReply, activePrimaryAddrForReply);
  }, [openSessionInTerminal, activeCardKeyForReply, activePrimaryAddrForReply]);

  // External Shell Glance
  if (resolvedExternal) {
    return (
      <RadarExternalGlance
        session={resolvedExternal}
        onOpenTerminal={openSessionInTerminal}
      />
    );
  }

  // Fleet Overview Glance when no specific worktree is selected
  if (!resolvedWorktree) {
    return <RadarFleetOverview mergedWorktrees={mergedWorktrees} />;
  }

  // Worktree Quick Glance
  const { key: cardKey, normPath, project, worktree, sessions } = resolvedWorktree;
  const primary = preferredPrimary;
  const isLive = Boolean(primary && primary.terminal.state === "live");
  const bucket = primary?.bucket ?? "idle";
  const isNeedsYou = bucket === "needs_you";
  const isReady = bucket === "ready";
  const isRunning = bucket === "running";
  const canQuickApprove = Boolean(
    primary && isLive && isPermissionApprovalPending(primary.terminal)
  );

  const customNote = cardMeta?.note?.trim() || "";
  const sessionBranchHint =
    primary?.terminal.labels["jjdr.branch"] ??
    sessions[0]?.terminal.labels["jjdr.branch"] ??
    null;
  const display = resolveWorktreeDisplay({
    worktree,
    displayName: cardMeta?.display_name,
    isAutoReview: isAutoReviewWt,
    autoReviewJob,
    sessionBranchHint,
  });
  const titleText = display.titleText;

  const statusBannerText = primary?.terminal.status?.msg || "";
  const hasGitChanges =
    worktree.dirty_count > 0 ||
    worktree.added_lines > 0 ||
    worktree.deleted_lines > 0;

  const stateMeta = isNeedsYou
    ? { label: "확인 필요", bg: "var(--action-soft)", border: "var(--action-border)", fg: "var(--action-fg)", pulse: true }
    : isReady
    ? { label: "완료 · 대기 중", bg: "var(--ready-soft)", border: "var(--ready-border)", fg: "var(--ready-fg)", pulse: false }
    : isRunning
    ? { label: "작업 중", bg: "var(--run-soft)", border: "var(--run-border)", fg: "var(--run-fg)", pulse: true }
    : { label: "대기 (Standby)", bg: "var(--pill-bg)", border: "var(--pill-border)", fg: "var(--text-muted)", pulse: false };

  const launchAgentLabel = resolveWorktreeLaunchLabel({
    worktreePath: worktree.path,
    projectDefaultAgent: project.default_agent,
    lastAgentByWorktree: lastWorktreeAgent ? { [normPath]: lastWorktreeAgent } : undefined,
  });

  const handleLaunchDefaultAi = async (withSplitShell: boolean) => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const app = useAppStore.getState();
      let primaryAddr: string | null =
        (primary && isLive ? primary.address : null) ??
        findLiveTerminalForWorktree(app.terminals, worktree.path, { projectId: project.id, preferredAddress: primary?.address ?? rememberedSessionAddr })?.address ??
        null;

      if (!primaryAddr) {
        const argv = resolveWorktreeLaunchArgv({ worktreePath: worktree.path, projectDefaultAgent: project.default_agent, lastAgentByWorktree: app.lastAgentByWorktree });
        primaryAddr = await launchSession({ project_id: project.id, cwd: worktree.path, branch: worktree.branch, argv, name: `${project.name}-${display.sessionNameBranch}`, autonomous: true });
        useAppStore.getState().recordLastAgent(normPath, argv);
      }

      if (!primaryAddr) return;

      if (withSplitShell) {
        const existingSplit = useUiStore.getState().tabSplitsByPrimary[primaryAddr];
        const existingShellLive = existingSplit?.shellAddress
          ? liveSessions.some((s) => s.address === existingSplit.shellAddress)
          : false;

        if (existingShellLive && existingSplit?.shellAddress) {
          useUiStore.getState().setTabSplit(primaryAddr, {
            shellAddress: existingSplit.shellAddress,
            open: true,
          });
        } else {
          const curShells = countWorktreeLiveShells(
            useAppStore.getState().computed.allSessions,
            worktree.path,
            project.id
          );
          if (curShells < MAX_SHELLS_PER_WORKTREE) {
            const shellAddr = await launchSession({
              project_id: project.id,
              cwd: worktree.path,
              branch: worktree.branch,
              argv: [],
              name: `${project.name}-${display.sessionNameBranch}-sh`,
            });
            if (shellAddr) {
              useUiStore
                .getState()
                .setTabSplit(primaryAddr, { shellAddress: shellAddr, open: true });
            }
          } else {
            useUiStore
              .getState()
              .showToast(
                `한 Worktree당 Shell은 최대 ${MAX_SHELLS_PER_WORKTREE}개까지 열 수 있습니다.`,
                "info"
              );
          }
        }
      }

      const ui = useUiStore.getState();
      ui.selectCardAndAttach({
        cardKey,
        address: primaryAddr,
        attach: true,
        remember: true,
        focusTerminal: !withSplitShell,
      });
      if (withSplitShell) {
        ui.requestSplitFocus();
      }
    } catch (err) {
      useUiStore.getState().showToast(`세션 시작 실패: ${String(err)}`, "error");
    } finally {
      setBusyAction(false);
    }
  };

  const handleLaunchShellOnly = async () => {
    if (busyAction) return;
    const curShells = countWorktreeLiveShells(
      useAppStore.getState().computed.allSessions,
      worktree.path,
      project.id
    );
    if (curShells >= MAX_SHELLS_PER_WORKTREE) {
      useUiStore
        .getState()
        .showToast(
          `한 Worktree당 Shell은 최대 ${MAX_SHELLS_PER_WORKTREE}개까지 열 수 있습니다.`,
          "info"
        );
      return;
    }
    setBusyAction(true);
    try {
      const shellAddr = await launchSession({
        project_id: project.id,
        cwd: worktree.path,
        branch: worktree.branch,
        argv: [],
        name: `${project.name}-${display.sessionNameBranch}-sh`,
      });
      if (shellAddr) {
        openSessionInTerminal(cardKey, shellAddr);
      }
    } catch (err) {
      useUiStore.getState().showToast(`Shell 시작 실패: ${String(err)}`, "error");
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenFolder = async () => {
    try {
      await openInExplorer(worktree.path);
    } catch (err) {
      useUiStore.getState().showToast(`폴더 열기 실패: ${String(err)}`, "error");
    }
  };

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto px-7 py-6 select-none">
      <div className="max-w-3xl w-full mx-auto space-y-6">
        {/* 1. Big Hero Header */}
        <div className="space-y-3">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span
              className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold"
              style={{
                backgroundColor: `${project.color}22`,
                color: project.color,
                border: `1px solid ${project.color}45`,
              }}
            >
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: project.color }}
              />
              {project.name}
            </span>

            <span
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold"
              style={{
                background: stateMeta.bg,
                border: `1px solid ${stateMeta.border}`,
                color: stateMeta.fg,
              }}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  stateMeta.pulse ? "jjdr-dot-pulse" : ""
                }`}
                style={{ backgroundColor: stateMeta.fg }}
              />
              {stateMeta.label}
            </span>

            {primary && (
              <span
                className="text-xs font-mono-code font-semibold tabular-nums"
                style={{ color: "var(--text-muted)" }}
              >
                {primary.agentLabel} · {formatElapsed(primary.elapsedMs)}
              </span>
            )}
          </div>

          <div className="space-y-1">
            <h1
              className="text-[24px] font-extrabold tracking-tight leading-tight break-words"
              style={{ color: "var(--text-primary)" }}
            >
              {titleText}
            </h1>
            {display.branchSubtitle && display.branchSubtitle !== titleText && (
              <div
                className="inline-flex items-center gap-1.5 text-xs font-mono-code"
                style={{ color: display.isUnexpectedDetached ? "var(--warn-fg)" : "var(--text-muted)" }}
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>{display.branchSubtitle}</span>
              </div>
            )}
          </div>

          {statusBannerText && (
            <p
              className="text-[14px] font-medium leading-relaxed"
              style={{
                color: isNeedsYou
                  ? "var(--action-fg)"
                  : "var(--text-secondary)",
              }}
            >
              {statusBannerText}
            </p>
          )}
        </div>

        <FlowGlanceStrip
          projectId={project.id}
          projectName={project.name}
          worktreePath={worktree.path}
          branch={worktree.branch}
          sessionAddress={primary?.address ?? null}
        />

        {/* 2. Big High-Visibility Action Bar */}
        <div className="flex items-center gap-2.5 flex-wrap">
          {canQuickApprove && primary && (
            <button
              type="button"
              onClick={() => void approveTerminal(primary.address)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-bold cursor-pointer shadow-sm transition-opacity hover:opacity-90"
              style={{
                background: "var(--action-fg)",
                color: "#ffffff",
              }}
            >
              <Check className="w-4 h-4" />
              <span>바로 승인 (Enter)</span>
            </button>
          )}

          {isReady && primary && (
            <button
              type="button"
              onClick={() =>
                acknowledgeReadySession(primary, {
                  showFeedbackToast: true,
                  toastLabel: titleText,
                })
              }
              title="완료 확인 (Zen 도장 찍기와 동일하게 처리)"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-extrabold cursor-pointer shadow-sm transition-opacity hover:opacity-90"
              style={{
                background: "var(--ready-fg)",
                color: "#091712",
              }}
            >
              <Check className="w-4 h-4" />
              <span>완료 확인</span>
            </button>
          )}

          {isLive && primary ? (
            <>
              <button
                type="button"
                onClick={() => openSessionInTerminal(cardKey, primary.address)}
                className="jjdr-primary-btn inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-bold cursor-pointer shadow-sm"
              >
                <Terminal className="w-4 h-4" />
                <span>터미널 열기</span>
                <kbd className="text-[11px] font-mono-code opacity-80">
                  Enter
                </kbd>
              </button>

              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleLaunchDefaultAi(true)}
                className="jjdr-pill inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-sm font-bold cursor-pointer disabled:opacity-50"
                style={{ color: "var(--text-primary)" }}
              >
                <Rows2 className="w-4 h-4" style={{ color: "var(--accent)" }} />
                <span>AI + Shell 분할 열기</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleLaunchDefaultAi(false)}
                className="jjdr-primary-btn inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-bold cursor-pointer shadow-sm disabled:opacity-50"
              >
                <Play className="w-4 h-4" />
                <span>{launchAgentLabel} 시작</span>
                <kbd className="text-[11px] font-mono-code opacity-80">
                  Enter
                </kbd>
              </button>

              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleLaunchDefaultAi(true)}
                className="jjdr-pill inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-sm font-bold cursor-pointer disabled:opacity-50"
                style={{ color: "var(--text-primary)" }}
              >
                <Rows2 className="w-4 h-4" style={{ color: "var(--accent)" }} />
                <span>AI + Shell 함께 시작</span>
              </button>

              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleLaunchShellOnly()}
                className="jjdr-pill inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full text-sm font-semibold cursor-pointer disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
              >
                <Terminal className="w-4 h-4" />
                <span>Shell</span>
              </button>
            </>
          )}

          {/* Secondary Compact Pills */}
          <div className="flex items-center gap-1.5 ml-auto">
            {hasGitChanges && (
              <button
                type="button"
                onClick={() =>
                  useUiStore.getState().setDiffTarget({
                    projectId: project.id,
                    worktreePath: worktree.path,
                    branch: worktree.branch,
                  })
                }
                className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-2 rounded-full text-xs font-bold cursor-pointer"
                style={{ color: "var(--text-primary)" }}
              >
                <FileDiff className="w-3.5 h-3.5" />
                <span>
                  Diff{worktree.dirty_count > 0 ? ` (${worktree.dirty_count})` : ""}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleOpenFolder()}
              title="탐색기에서 폴더 열기"
              className="jjdr-pill p-2 rounded-full cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <FolderOpen className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() =>
                useUiStore.getState().setEditWorktreeTarget({
                  projectId: project.id,
                  worktreePath: worktree.path,
                  branch: worktree.branch,
                  isMain: worktree.is_main,
                  isDetached: worktree.is_detached,
                  headSha: worktree.head,
                  rebaseBranch: worktree.rebase_branch ?? null,
                  sessionBranchHint,
                })
              }
              title="이름 / 메모 수정"
              className="jjdr-pill p-2 rounded-full cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Pencil className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() =>
                useUiStore.getState().setLaunchTarget({
                  projectId: project.id,
                  cwd: worktree.path,
                  branch: worktree.branch,
                  defaultAgent: project.default_agent,
                })
              }
              title="다른 AI / 세션 선택 실행"
              className="jjdr-pill p-2 rounded-full cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </div>

        {(display.isUnexpectedDetached || display.isRebasing) && (
          <DetachedWorktreeBanner
            project={project}
            worktree={worktree}
            sessionBranchHint={sessionBranchHint}
            primarySessionAddress={isLive && primary ? primary.address : null}
            cardKey={cardKey}
            onOpenTerminal={openSessionInTerminal}
          />
        )}

        {/* 3. Merged Cleanup Banner (only when merged & removable) */}
        {worktree.is_merged && !worktree.is_main && (
          <div
            className="rounded-[16px] px-4 py-3 flex items-center justify-between gap-3"
            style={{
              background: "var(--ready-bg)",
              border: "1px solid var(--ready-border)",
            }}
          >
            <span
              className="text-sm font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              이미 머지된 Worktree입니다. 깔끔하게 정리할 수 있어요.
            </span>
            <button
              type="button"
              onClick={() =>
                useUiStore.getState().setTeardownTarget({
                  projectId: project.id,
                  worktreePath: worktree.path,
                  branch: worktree.branch,
                  isMerged: true,
                  dirtyCount: worktree.dirty_count,
                  terminalAddresses: sessions.map((s) => s.address),
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer shrink-0"
              style={{
                background: "var(--action-soft)",
                border: "1px solid var(--action-border)",
                color: "var(--action-fg)",
              }}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Worktree 정리</span>
            </button>
          </div>
        )}

        {/* 4. Live Output Preview Snippet (0ms, no xterm) */}
        {isLive && previewLines.length > 0 && (
          <div
            onClick={() => primary && openSessionInTerminal(cardKey, primary.address)}
            title="클릭하여 터미널로 들어가기"
            className="rounded-[18px] overflow-hidden cursor-pointer transition-colors"
            style={{
              background: "var(--term-bg)",
              border: "1px solid var(--term-border)",
            }}
          >
            <div
              className="px-4 py-2 flex items-center justify-between text-xs font-semibold"
              style={{
                background: "var(--term-header-bg)",
                borderBottom: "1px solid rgba(255,255,255,0.06)",
                color: "var(--text-muted)",
              }}
            >
              <span>최근 출력 미리보기</span>
              <span style={{ color: "var(--accent)" }}>클릭해서 열기 →</span>
            </div>
            <div className="p-4 font-mono-code text-[13px] leading-relaxed text-slate-200 space-y-0.5 overflow-x-auto">
              {previewLines.map((line, idx) => (
                <div key={idx} className="truncate">
                  {line || "\u00A0"}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 4.5 Zero-Terminal Quick Reply Bar */}
        {isLive && primary && !isPlainShellSession(primary) && (
          <QuickReplyBar
            session={primary}
            onOpenTerminal={handleOpenQuickReplyTerminal}
          />
        )}

        {/* 5. Conditional Context Blocks (rendered ONLY when present) */}
        {customNote && (
          <div
            className="rounded-[16px] px-4 py-3 text-sm leading-relaxed"
            style={{
              background: "var(--card-bg)",
              border: "1px solid var(--card-border)",
              color: "var(--text-secondary)",
            }}
          >
            {customNote}
          </div>
        )}

        {showOverlap && worktree.overlap_files.length > 0 && (
          <div
            className="rounded-[16px] px-4 py-3 space-y-1.5"
            style={{
              background: "var(--warn-soft)",
              border: "1px solid var(--warn-border)",
            }}
          >
            <div
              className="inline-flex items-center gap-1.5 text-xs font-bold"
              style={{ color: "var(--warn-fg)" }}
            >
              <AlertTriangle className="w-4 h-4" />
              <span>다른 Worktree와 겹치는 수정 파일 ({worktree.overlap_files.length})</span>
            </div>
            <div
              className="text-xs font-mono-code space-y-0.5"
              style={{ color: "var(--text-secondary)" }}
            >
              {worktree.overlap_files.slice(0, 5).map((f) => (
                <div key={f} className="truncate">
                  {f}
                </div>
              ))}
            </div>
          </div>
        )}

        {authoredReview && (
          <AuthorReviewStatusBar
            review={authoredReview}
            projectId={project.id}
            projectName={project.name}
            worktreePath={worktree.path}
          />
        )}

        {liveSessions.length > 0 && (
          <div className="space-y-2">
            <div
              className="text-xs font-bold"
              style={{ color: "var(--text-muted)" }}
            >
              열린 세션 ({liveSessions.length})
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {liveSessions.map((sess) => {
                const isShell = isPlainShellSession(sess);
                return (
                  <button
                    key={sess.address}
                    type="button"
                    onClick={() => openSessionInTerminal(cardKey, sess.address)}
                    className="jjdr-pill inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {isShell ? (
                      <Terminal className="w-3.5 h-3.5 text-slate-300" />
                    ) : (
                      <Bot className="w-3.5 h-3.5 text-sky-400" />
                    )}
                    <span className="font-mono-code">{sess.agentLabel}</span>
                    <span
                      className="text-[11px] font-mono-code"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {formatElapsed(sess.elapsedMs)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
