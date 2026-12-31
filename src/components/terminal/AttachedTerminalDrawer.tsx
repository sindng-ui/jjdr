import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  killTerminal,
  launchSession,
  openExternalUrl,
  openInExplorer,
  popoutExternalTerminal,
} from "../../services/tauriBridge";
import { usePrBadgePopoverStore } from "../../store/prBadgePopoverStore";
import { TerminalSessionTabs } from "./TerminalSessionTabs";
import { TerminalDrawerHeader } from "./TerminalDrawerHeader";
import { TerminalPresetBar } from "./TerminalPresetBar";
import { TerminalEmptyState } from "./TerminalEmptyState";
import { FinishedSessionBanner } from "./FinishedSessionBanner";
import { SplitShellPane } from "./SplitShellPane";
import { useXtermSession } from "../../hooks/useXtermSession";
import { useDrawerWorkspaceSlots } from "../../hooks/useDrawerWorkspaceSlots";
import { useDrawerResize } from "../../hooks/useDrawerResize";
import {
  cardKeyForSession,
  countWorktreeLiveShells,
  MAX_SHELLS_PER_WORKTREE,
} from "../../utils/worktreeSessions";
import type { SplitDirection } from "../../utils/terminalSplit";
import {
  findLiveTerminalForWorktree,
  resolveWorktreeLaunchArgv,
  resolveWorktreeLaunchLabel,
} from "../../utils/worktreeLaunchGuard";
import { normalizePath } from "../../workers/dashboardLogic";

import type { PromptPreset } from "../../types/domain";

const EMPTY_PRESETS: PromptPreset[] = [];

interface AttachedTerminalDrawerProps {
  hiddenGrace?: boolean;
}

export const AttachedTerminalDrawer = React.memo(
  function AttachedTerminalDrawer({
    hiddenGrace = false,
  }: AttachedTerminalDrawerProps) {
    const viewMode = useUiStore((s) => s.viewMode);
    const docTerminalSplitMode = useUiStore((s) => s.docTerminalSplitMode);
    const terminalDrawerOpen = useUiStore((s) => s.terminalDrawerOpen);
    const terminalWidthPx = useUiStore((s) => s.terminalWidthPx);
    const setTabSplit = useUiStore((s) => s.setTabSplit);
    const clearTabSplit = useUiStore((s) => s.clearTabSplit);
    const splitPaneRatio = useUiStore((s) => s.splitPaneRatio);
    const splitHorizontalRatio = useUiStore((s) => s.splitHorizontalRatio);
    const focusedTerminalSlot = useUiStore((s) => s.focusedTerminalSlot);
    const setFocusedTerminalSlot = useUiStore((s) => s.setFocusedTerminalSlot);
    const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);
    const requestSplitFocus = useUiStore((s) => s.requestSplitFocus);
    const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
    const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
    const detachToEmptyDrawer = useUiStore((s) => s.detachToEmptyDrawer);
    const closeTerminalDrawer = useUiStore((s) => s.closeTerminalDrawer);
    const rememberCardSession = useUiStore((s) => s.rememberCardSession);
    const setDiffTarget = useUiStore((s) => s.setDiffTarget);
    const setLaunchTarget = useUiStore((s) => s.setLaunchTarget);
    const openSettingsAt = useUiStore((s) => s.openSettingsAt);
    const showToast = useUiStore((s) => s.showToast);

    const promptPresets = useAppStore((s) => s.settings.prompt_presets) ?? EMPTY_PRESETS;
    const {
      attachedAddress,
      isAttachedFinished,
      attachedExitCode,
      finishedFallbackTitle,
      workspaceSlots,
      session,
      primaryStreamAddr,
      activeSplitShell,
      activeSplitOpen,
      activeSplitDirection,
      selectedWorktreeInfo,
      activeDisplayName,
      activePrBadge,
      activeProjectId,
      activeProjectName,
      activeWtPath,
      activeBranch,
      worktreeShellCount,
    } = useDrawerWorkspaceSlots();

    const isHorizontalSplit = activeSplitDirection === "horizontal";

    const drawerRef = useRef<HTMLElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const primaryPaneRef = useRef<HTMLDivElement>(null);
    const primaryContainerRef = useRef<HTMLDivElement>(null);
    const [spawningShell, setSpawningShell] = useState(false);

    const handleFocusPrimary = useCallback(() => {
      setFocusedTerminalSlot("primary");
    }, [setFocusedTerminalSlot]);

    const handleFocusSplit = useCallback(() => {
      setFocusedTerminalSlot("split");
    }, [setFocusedTerminalSlot]);

    const {
      statusText,
      rendererMode,
      isStage1Truncated,
      loadFullHistory,
      fitNow,
      focusNow,
      forceRefresh,
      getActiveChannel,
    } = useXtermSession(primaryContainerRef, primaryStreamAddr, {
        keepExisting: true,
        slot: "primary",
        hiddenGrace,
        autoFocusOnAttach:
          !hiddenGrace && focusedTerminalSlot !== "split" && !docTerminalSplitMode,
        onFocused: handleFocusPrimary,
      });

    const isRadarMode = viewMode === "radar" && !docTerminalSplitMode;

    const {
      resizingWidth,
      resizingSplit,
      handleStartResizeWidth,
      handleResetWidth,
      handleStartResizeSplit,
      handleResetSplitRatio,
    } = useDrawerResize({
      drawerRef,
      bodyRef,
      primaryPaneRef,
      isRadarMode,
      isHorizontalSplit,
      fitNow,
    });

    // Re-fit primary XTerm cleanly after split/drawer visibility transitions
    // (ResizeObserver inside useXtermSession handles smooth width/ratio drags without timer churn,
    // and live worktree switches already size before attach without an extra 80ms redraw timer)
    useEffect(() => {
      if (hiddenGrace || (!terminalDrawerOpen && !docTerminalSplitMode)) return;
      const timer = setTimeout(() => fitNow(), 80);
      return () => clearTimeout(timer);
    }, [
      hiddenGrace,
      isRadarMode,
      docTerminalSplitMode,
      activeSplitOpen,
      activeSplitDirection,
      terminalDrawerOpen,
      fitNow,
    ]);

    // Remember active primary tab per worktree (primitive deps prevent re-running on turn/status updates)
    const sessionCardKey = session ? cardKeyForSession(session) : null;
    const sessionAddr = session?.address ?? null;
    useEffect(() => {
      if (sessionCardKey && sessionAddr && primaryStreamAddr === sessionAddr) {
        rememberCardSession(sessionCardKey, sessionAddr);
      }
    }, [sessionCardKey, sessionAddr, primaryStreamAddr, rememberCardSession]);

    // Reset focus slot to primary whenever split closes
    useEffect(() => {
      if (!activeSplitOpen && focusedTerminalSlot === "split") {
        setFocusedTerminalSlot("primary");
      }
    }, [activeSplitOpen, focusedTerminalSlot, setFocusedTerminalSlot]);

    const handleSelectTab = useCallback(
      (primaryAddr: string) => {
        setSelectedAddress(primaryAddr);
        setAttachedAddress(primaryAddr);
        setFocusedTerminalSlot("primary");
        requestTerminalFocus();
        if (session) {
          rememberCardSession(cardKeyForSession(session), primaryAddr);
        }
      },
      [
        session,
        setSelectedAddress,
        setAttachedAddress,
        setFocusedTerminalSlot,
        requestTerminalFocus,
        rememberCardSession,
      ]
    );

    const handleCloseTab = useCallback(
      async (primaryAddr: string) => {
        const targetSlot = workspaceSlots.find(
          (slot) => slot.primary.address === primaryAddr
        );
        const remaining = workspaceSlots.filter(
          (slot) => slot.primary.address !== primaryAddr
        );
        try {
          // Kill companion shell alongside parent tab if paired
          const kills: Promise<unknown>[] = [killTerminal(primaryAddr, true)];
          if (targetSlot?.splitShell) {
            kills.push(killTerminal(targetSlot.splitShell.address, true));
          }
          clearTabSplit(primaryAddr);
          await Promise.allSettled(kills);

          if (primaryStreamAddr === primaryAddr) {
            const next = remaining[0]?.primary ?? null;
            if (next) {
              setSelectedAddress(next.address);
              setAttachedAddress(next.address);
              setFocusedTerminalSlot("primary");
              rememberCardSession(cardKeyForSession(next), next.address);
            } else if (isRadarMode) {
              closeTerminalDrawer();
            } else {
              detachToEmptyDrawer();
            }
          }
        } catch (err) {
          showToast(`세션 종료 실패: ${String(err)}`, "error");
        }
      },
      [
        workspaceSlots,
        primaryStreamAddr,
        isRadarMode,
        clearTabSplit,
        setSelectedAddress,
        setAttachedAddress,
        setFocusedTerminalSlot,
        closeTerminalDrawer,
        detachToEmptyDrawer,
        rememberCardSession,
        showToast,
      ]
    );

    const handleToggleSplit = useCallback(
      async (direction: SplitDirection = "vertical") => {
        if (!session || !primaryStreamAddr) return;
        if (activeSplitShell) {
          // Mutually exclusive: clicking the active direction folds; clicking the other direction switches layout keeping the same PTY
          const nextOpen =
            activeSplitOpen && activeSplitDirection === direction ? false : true;
          setTabSplit(primaryStreamAddr, {
            shellAddress: activeSplitShell.address,
            open: nextOpen,
            direction,
          });
          if (nextOpen) {
            requestSplitFocus();
          } else {
            requestTerminalFocus();
          }
          return;
        }

        if (!session.worktreePath || spawningShell) return;
        const curShells = countWorktreeLiveShells(
          useAppStore.getState().computed.allSessions,
          session.worktreePath,
          session.projectId
        );
        if (curShells >= MAX_SHELLS_PER_WORKTREE) {
          showToast(
            `한 Worktree당 Shell은 최대 ${MAX_SHELLS_PER_WORKTREE}개까지 열 수 있습니다.`,
            "info"
          );
          return;
        }

        setSpawningShell(true);
        try {
          const newShellAddr = await launchSession({
            project_id: session.projectId ?? undefined,
            cwd: session.worktreePath,
            branch: session.branch || undefined,
            argv: [],
            name: session.projectName
              ? `${session.projectName}-${session.branch || "main"}-sh`
              : undefined,
          });
          if (newShellAddr) {
            setTabSplit(primaryStreamAddr, {
              shellAddress: newShellAddr,
              open: true,
              direction,
            });
            requestSplitFocus();
          }
        } catch (err) {
          showToast(`Shell 분할 생성 실패: ${String(err)}`, "error");
        } finally {
          setSpawningShell(false);
        }
      },
      [
        session,
        primaryStreamAddr,
        activeSplitShell,
        activeSplitOpen,
        activeSplitDirection,
        spawningShell,
        setTabSplit,
        requestSplitFocus,
        requestTerminalFocus,
        showToast,
      ]
    );

    const handleHideSplit = useCallback(() => {
      if (!primaryStreamAddr || !activeSplitShell) return;
      setTabSplit(primaryStreamAddr, {
        shellAddress: activeSplitShell.address,
        open: false,
        direction: activeSplitDirection,
      });
      requestTerminalFocus();
    }, [
      primaryStreamAddr,
      activeSplitShell,
      activeSplitDirection,
      setTabSplit,
      requestTerminalFocus,
    ]);

    const handleCloseSplitShell = useCallback(async () => {
      if (!primaryStreamAddr || !activeSplitShell) return;
      const addr = activeSplitShell.address;
      clearTabSplit(primaryStreamAddr);
      requestTerminalFocus();
      try {
        await killTerminal(addr, true);
      } catch (err) {
        showToast(`하단 Shell 종료 실패: ${String(err)}`, "error");
      }
    }, [primaryStreamAddr, activeSplitShell, clearTabSplit, requestTerminalFocus, showToast]);

    const handleAddShell = useCallback(async () => {
      const targetProjId = session?.projectId ?? selectedWorktreeInfo?.project.id;
      const targetCwd = session?.worktreePath ?? selectedWorktreeInfo?.worktree.path;
      const targetBranch = session?.branch ?? selectedWorktreeInfo?.worktree.branch;
      const targetProjName = session?.projectName ?? selectedWorktreeInfo?.project.name;
      const cardKey = session
        ? cardKeyForSession(session)
        : selectedWorktreeInfo?.key;
      if (!targetCwd || spawningShell) return;

      const curShells = countWorktreeLiveShells(
        useAppStore.getState().computed.allSessions,
        targetCwd,
        targetProjId
      );
      if (curShells >= MAX_SHELLS_PER_WORKTREE) {
        showToast(
          `한 Worktree당 Shell은 최대 ${MAX_SHELLS_PER_WORKTREE}개까지 열 수 있습니다.`,
          "info"
        );
        return;
      }

      setSpawningShell(true);
      try {
        const newAddr = await launchSession({
          project_id: targetProjId ?? undefined,
          cwd: targetCwd,
          branch: targetBranch || undefined,
          argv: [],
          name: targetProjName
            ? `${targetProjName}-${targetBranch || "main"}-sh`
            : undefined,
        });
        if (newAddr) {
          setSelectedAddress(newAddr);
          setAttachedAddress(newAddr);
          setFocusedTerminalSlot("primary");
          if (cardKey) rememberCardSession(cardKey, newAddr);
        }
      } catch (err) {
        showToast(`PowerShell 추가 실패: ${String(err)}`, "error");
      } finally {
        setSpawningShell(false);
      }
    }, [
      session,
      selectedWorktreeInfo,
      spawningShell,
      setSelectedAddress,
      setAttachedAddress,
      setFocusedTerminalSlot,
      rememberCardSession,
      showToast,
    ]);

    const selectedNormWtPath = selectedWorktreeInfo
      ? normalizePath(selectedWorktreeInfo.worktree.path)
      : null;
    const selectedLastAgent = useAppStore((s) =>
      selectedNormWtPath ? s.lastAgentByWorktree[selectedNormWtPath] : undefined
    );
    const emptyDefaultAgentLabel = useMemo(() => {
      if (!selectedWorktreeInfo) return undefined;
      return resolveWorktreeLaunchLabel({
        worktreePath: selectedWorktreeInfo.worktree.path,
        projectDefaultAgent: selectedWorktreeInfo.project.default_agent,
        lastAgentByWorktree:
          selectedNormWtPath && selectedLastAgent
            ? { [selectedNormWtPath]: selectedLastAgent }
            : undefined,
      });
    }, [selectedWorktreeInfo, selectedNormWtPath, selectedLastAgent]);

    const handleLaunchDefaultAi = useCallback(async () => {
      if (!selectedWorktreeInfo || spawningShell) return;
      const { project, worktree, key } = selectedWorktreeInfo;
      const app = useAppStore.getState();
      const existingLive = findLiveTerminalForWorktree(app.terminals, worktree.path, {
        projectId: project.id,
      });
      if (existingLive) {
        setSelectedAddress(existingLive.address);
        setAttachedAddress(existingLive.address);
        setFocusedTerminalSlot("primary");
        rememberCardSession(key, existingLive.address);
        return;
      }
      setSpawningShell(true);
      try {
        const argv = resolveWorktreeLaunchArgv({
          worktreePath: worktree.path,
          projectDefaultAgent: project.default_agent,
          lastAgentByWorktree: app.lastAgentByWorktree,
        });
        const newAddr = await launchSession({
          project_id: project.id,
          cwd: worktree.path,
          branch: worktree.branch,
          argv,
          name: `${project.name}-${worktree.branch || "main"}`,
          autonomous: true,
        });
        useAppStore.getState().recordLastAgent(normalizePath(worktree.path), argv);
        if (newAddr) {
          setSelectedAddress(newAddr);
          setAttachedAddress(newAddr);
          setFocusedTerminalSlot("primary");
          rememberCardSession(key, newAddr);
        }
      } catch (err) {
        showToast(`AI 시작 실패: ${String(err)}`, "error");
      } finally {
        setSpawningShell(false);
      }
    }, [
      selectedWorktreeInfo,
      spawningShell,
      setSelectedAddress,
      setAttachedAddress,
      setFocusedTerminalSlot,
      rememberCardSession,
      showToast,
    ]);

    const handleAddAi = useCallback(() => {
      const projectsList = useAppStore.getState().projects;
      if (session) {
        const proj = session.projectId
          ? projectsList.find((p) => p.id === session.projectId)
          : undefined;
        setLaunchTarget({
          projectId: session.projectId ?? undefined,
          cwd: session.worktreePath,
          branch: session.branch || undefined,
          defaultAgent: proj?.default_agent,
        });
      } else if (selectedWorktreeInfo) {
        setLaunchTarget({
          projectId: selectedWorktreeInfo.project.id,
          cwd: selectedWorktreeInfo.worktree.path,
          branch: selectedWorktreeInfo.worktree.branch,
          defaultAgent: selectedWorktreeInfo.project.default_agent,
        });
      }
    }, [session, selectedWorktreeInfo, setLaunchTarget]);

    const handleOpenFolder = useCallback(async () => {
      const targetPath = session?.worktree?.path || session?.worktreePath;
      if (!targetPath) return;
      try {
        await openInExplorer(targetPath);
      } catch (err) {
        showToast(`폴더 열기 실패: ${String(err)}`, "error");
      }
    }, [session, showToast]);

    const handleOpenDiff = useMemo(() => {
      if (session?.projectId && session.worktree) {
        const pid = session.projectId;
        const wtPath = session.worktree.path;
        const br = session.worktree.branch;
        return () => setDiffTarget({ projectId: pid, worktreePath: wtPath, branch: br });
      }
      if (selectedWorktreeInfo) {
        const pid = selectedWorktreeInfo.project.id;
        const wtPath = selectedWorktreeInfo.worktree.path;
        const br = selectedWorktreeInfo.worktree.branch;
        return () => setDiffTarget({ projectId: pid, worktreePath: wtPath, branch: br });
      }
      return undefined;
    }, [session, selectedWorktreeInfo, setDiffTarget]);

    const handlePopout = useMemo(
      () =>
        primaryStreamAddr
          ? () => void popoutExternalTerminal(primaryStreamAddr)
          : undefined,
      [primaryStreamAddr]
    );

    const handlePrBadgeClick = useMemo(() => {
      if (!activePrBadge) return undefined;
      if (activePrBadge.isAutoReview) {
        if (!activePrBadge.prUrl) return undefined;
        const url = activePrBadge.prUrl;
        return () => void openExternalUrl(url);
      }
      if (activePrBadge.canEdit && activeProjectId && activeWtPath) {
        const projectId = activeProjectId;
        const projectName = activeProjectName || "Project";
        const worktreePath = activeWtPath;
        const branch = activeBranch || "";
        return (rect: DOMRect) => {
          usePrBadgePopoverStore.getState().open({
            x: rect.left,
            y: rect.bottom + 6,
            projectId,
            projectName,
            worktreePath,
            branch,
          });
        };
      }
      if (activePrBadge.prUrl) {
        const url = activePrBadge.prUrl;
        return () => void openExternalUrl(url);
      }
      return undefined;
    }, [
      activePrBadge,
      activeProjectId,
      activeProjectName,
      activeWtPath,
      activeBranch,
    ]);

    const handleOpenPresetSettings = useCallback(
      () => openSettingsAt("ai", "settings-prompt-presets"),
      [openSettingsAt]
    );

    const handleCloseTabVoid = useCallback(
      (addr: string) => void handleCloseTab(addr),
      [handleCloseTab]
    );

    const handleToggleSplitVoid = useCallback(
      (dir: SplitDirection) => void handleToggleSplit(dir),
      [handleToggleSplit]
    );

    const handleOpenFolderVoid = useCallback(
      () => void handleOpenFolder(),
      [handleOpenFolder]
    );

    const handleLaunchDefaultAiVoid = useCallback(
      () => void handleLaunchDefaultAi(),
      [handleLaunchDefaultAi]
    );

    const handleAddShellVoid = useCallback(
      () => void handleAddShell(),
      [handleAddShell]
    );

    const handleCloseSplitShellVoid = useCallback(
      () => void handleCloseSplitShell(),
      [handleCloseSplitShell]
    );

    const handleUnavailableSplit = useCallback(() => {
      if (primaryStreamAddr) clearTabSplit(primaryStreamAddr);
    }, [clearTabSplit, primaryStreamAddr]);

    const handleCloseToGlance = useCallback(() => {
      closeTerminalDrawer({ pinRadarGlance: isRadarMode });
    }, [closeTerminalDrawer, isRadarMode]);

    if (!hiddenGrace && !terminalDrawerOpen && !attachedAddress && !docTerminalSplitMode) {
      return null;
    }

    const canSpawnInWorktree = Boolean(session?.projectId && session.worktreePath);

    const widthStyle: React.CSSProperties | undefined = isRadarMode
      ? undefined
      : terminalWidthPx
      ? { width: `${terminalWidthPx}px` }
      : { width: docTerminalSplitMode ? "48%" : "50%" };

    return (
      <section
        ref={drawerRef}
        style={widthStyle}
        className={`relative h-full min-h-0 min-w-[360px] p-2.5 pl-0 flex ${
          isRadarMode ? "flex-1" : "max-w-[78%] shrink-0"
        }`}
      >
        {/* Left Drag-to-Resize Handle */}
        <div
          onPointerDown={handleStartResizeWidth}
          onDoubleClick={handleResetWidth}
          title={
            isRadarMode
              ? "드래그하여 좌우 영역 너비 조절 · 더블클릭 기본 폭 복원"
              : "드래그하여 터미널 너비 조절 · 더블클릭 기본 너비 복원"
          }
          className="group w-2.5 -ml-1 mr-0.5 flex items-center justify-center cursor-col-resize shrink-0 select-none"
        >
          <div
            className="w-1 h-14 rounded-full transition-transform group-hover:scale-y-150"
            style={{
              background: resizingWidth ? "var(--accent)" : "var(--pill-border)",
              opacity: resizingWidth ? 1 : 0.65,
            }}
          />
        </div>

        {/* Floating Rounded Terminal Card */}
        <div
          className="flex-1 h-full min-h-0 rounded-[18px] overflow-hidden flex flex-col text-slate-100 min-w-0"
          style={{
            background: "var(--term-bg)",
            border: "1px solid var(--term-border)",
          }}
        >
          <TerminalDrawerHeader
            session={session}
            attachedAddress={primaryStreamAddr}
            displayName={activeDisplayName}
            prBadge={activePrBadge}
            flowProjectId={activeProjectId}
            flowProjectName={activeProjectName}
            flowWorktreePath={activeWtPath}
            fallbackTitle={selectedWorktreeInfo?.project.name ?? finishedFallbackTitle}
            fallbackBranch={selectedWorktreeInfo?.worktree.branch}
            statusText={statusText}
            rendererMode={rendererMode}
            isRadarMode={isRadarMode}
            isFinished={isAttachedFinished}
            isStage1Truncated={isStage1Truncated}
            onPrBadgeClick={handlePrBadgeClick}
            onLoadFullHistory={
              primaryStreamAddr && !isAttachedFinished ? loadFullHistory : undefined
            }
            onForceRefresh={
              primaryStreamAddr && !isAttachedFinished ? forceRefresh : undefined
            }
            onOpenDiff={handleOpenDiff}
            onPopout={
              primaryStreamAddr && !isAttachedFinished ? handlePopout : undefined
            }
            onClose={handleCloseToGlance}
          />

          {primaryStreamAddr && !isAttachedFinished && promptPresets.length > 0 && (
            <TerminalPresetBar
              presets={promptPresets}
              targetAddress={primaryStreamAddr}
              getActiveChannel={getActiveChannel}
              onFocusTerminal={focusNow}
              onOpenSettings={handleOpenPresetSettings}
            />
          )}

          {primaryStreamAddr && (!isAttachedFinished || workspaceSlots.length > 0) && (
            <TerminalSessionTabs
              slots={workspaceSlots}
              activePrimaryAddress={primaryStreamAddr}
              activeSplitOpen={activeSplitOpen}
              activeSplitDirection={activeSplitDirection}
              activeHasSplitShell={Boolean(activeSplitShell)}
              canSpawnInWorktree={canSpawnInWorktree}
              spawningShell={spawningShell}
              shellCount={worktreeShellCount}
              onSelectTab={handleSelectTab}
              onCloseTab={handleCloseTabVoid}
              onToggleSplit={handleToggleSplitVoid}
              onOpenFolder={handleOpenFolderVoid}
              onAddAi={handleAddAi}
            />
          )}

          {isAttachedFinished && (
            <FinishedSessionBanner
              exitCode={attachedExitCode}
              defaultAgentLabel={emptyDefaultAgentLabel}
              canLaunch={Boolean(selectedWorktreeInfo)}
              launching={spawningShell}
              isRadarMode={isRadarMode}
              onRestartAi={handleLaunchDefaultAiVoid}
              onLaunchShell={handleAddShellVoid}
              onOpenGlance={isRadarMode ? handleCloseToGlance : undefined}
            />
          )}

          {/* Terminal Body: Single Primary or Vertical/Horizontal Split */}
          <div
            ref={bodyRef}
            className={`relative flex-1 min-h-0 w-full overflow-hidden flex ${
              activeSplitOpen && isHorizontalSplit ? "flex-row" : "flex-col"
            }`}
          >
            {/* Primary XTerm slot stays mounted while drawer stays open for 0ms WebGL reuse */}
            <div
              ref={primaryPaneRef}
              onMouseDown={handleFocusPrimary}
              style={
                primaryStreamAddr && activeSplitOpen
                  ? isHorizontalSplit
                    ? {
                        width: `${Math.round(splitHorizontalRatio * 1000) / 10}%`,
                        borderRight:
                          focusedTerminalSlot === "primary"
                            ? "2px solid var(--accent)"
                            : "1px solid transparent",
                      }
                    : {
                        height: `${Math.round(splitPaneRatio * 1000) / 10}%`,
                        borderBottom:
                          focusedTerminalSlot === "primary"
                            ? "2px solid var(--accent)"
                            : "1px solid transparent",
                      }
                  : undefined
              }
              className={`relative min-h-0 min-w-0 overflow-hidden ${
                activeSplitOpen && isHorizontalSplit ? "h-full" : "w-full"
              } ${
                primaryStreamAddr && activeSplitOpen ? "shrink-0" : "flex-1"
              }`}
            >
              <div
                className={`absolute inset-0 p-2.5 overflow-hidden ${
                  primaryStreamAddr
                    ? "visible opacity-100"
                    : "invisible opacity-0 pointer-events-none"
                }`}
              >
                <div
                  ref={primaryContainerRef}
                  className="w-full h-full overflow-hidden"
                />
              </div>

              {!primaryStreamAddr && (
                <div className="relative z-10 h-full min-h-0 flex overflow-y-auto">
                  <TerminalEmptyState
                    projectName={selectedWorktreeInfo?.project.name}
                    branch={selectedWorktreeInfo?.worktree.branch}
                    cwd={selectedWorktreeInfo?.worktree.path}
                    defaultAgent={emptyDefaultAgentLabel}
                    launching={spawningShell}
                    onLaunchDefaultAi={handleLaunchDefaultAiVoid}
                    onLaunchShell={handleAddShellVoid}
                    onOpenSessionPicker={handleAddAi}
                  />
                </div>
              )}
            </div>

            {/* Drag Divider + Companion Split Shell */}
            {primaryStreamAddr && activeSplitOpen && activeSplitShell && (
              <>
                <div
                  onPointerDown={handleStartResizeSplit}
                  onDoubleClick={handleResetSplitRatio}
                  title={
                    isHorizontalSplit
                      ? "드래그하여 좌우 비율 조절 · 더블클릭 기본 비율(55:45) 복원"
                      : "드래그하여 상하 비율 조절 · 더블클릭 기본 비율(62:38) 복원"
                  }
                  className={`group shrink-0 flex items-center justify-center select-none ${
                    isHorizontalSplit
                      ? "w-2 h-full cursor-col-resize"
                      : "h-2 w-full cursor-row-resize"
                  }`}
                  style={{ background: "rgba(255,255,255,0.03)" }}
                >
                  <div
                    className={`rounded-full transition-transform ${
                      isHorizontalSplit
                        ? "w-1 h-16 group-hover:scale-y-125"
                        : "h-1 w-16 group-hover:scale-x-125"
                    }`}
                    style={{
                      background: resizingSplit
                        ? "var(--accent)"
                        : "rgba(148,163,184,0.35)",
                      opacity: resizingSplit ? 1 : 0.75,
                    }}
                  />
                </div>

                <SplitShellPane
                  shellAddress={activeSplitShell.address}
                  direction={activeSplitDirection}
                  isFocused={focusedTerminalSlot === "split"}
                  label={activeSplitShell.agentLabel || "PowerShell"}
                  onFocusSlot={handleFocusSplit}
                  onHideSplit={handleHideSplit}
                  onCloseShell={handleCloseSplitShellVoid}
                  onUnavailable={handleUnavailableSplit}
                />
              </>
            )}
          </div>
        </div>
      </section>
    );
  }
);
