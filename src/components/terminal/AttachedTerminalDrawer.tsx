import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  killTerminal,
  launchSession,
  openInExplorer,
  popoutExternalTerminal,
} from "../../services/tauriBridge";
import { TerminalSessionTabs } from "./TerminalSessionTabs";
import { TerminalDrawerHeader } from "./TerminalDrawerHeader";
import { TerminalPresetBar } from "./TerminalPresetBar";
import { TerminalEmptyState } from "./TerminalEmptyState";
import { SplitShellPane } from "./SplitShellPane";
import { useXtermSession } from "../../hooks/useXtermSession";
import {
  cardKeyForSession,
  countWorktreeLiveShells,
  getWorktreeLiveSessions,
  MAX_SHELLS_PER_WORKTREE,
} from "../../utils/worktreeSessions";
import {
  buildWorkspaceTabSlots,
  DEFAULT_RADAR_NAV_WIDTH_PX,
  DEFAULT_SPLIT_HORIZONTAL_RATIO,
  DEFAULT_SPLIT_PANE_RATIO,
  resolvePrimaryAddressForTab,
  type SplitDirection,
} from "../../utils/terminalSplit";
import { normalizePath } from "../../workers/dashboardLogic";

const MIN_DRAWER_WIDTH_PX = 360;
const MAX_DRAWER_RATIO = 0.78;

export const AttachedTerminalDrawer = React.memo(
  function AttachedTerminalDrawer() {
    const viewMode = useUiStore((s) => s.viewMode);
    const terminalDrawerOpen = useUiStore((s) => s.terminalDrawerOpen);
    const attachedAddress = useUiStore((s) => s.attachedAddress);
    const selectedCardKey = useUiStore((s) => s.selectedCardKey);
    const terminalWidthPx = useUiStore((s) => s.terminalWidthPx);
    const setTerminalWidthPx = useUiStore((s) => s.setTerminalWidthPx);
    const radarNavWidthPx = useUiStore((s) => s.radarNavWidthPx);
    const setRadarNavWidthPx = useUiStore((s) => s.setRadarNavWidthPx);
    const tabSplitsByPrimary = useUiStore((s) => s.tabSplitsByPrimary);
    const setTabSplit = useUiStore((s) => s.setTabSplit);
    const clearTabSplit = useUiStore((s) => s.clearTabSplit);
    const splitPaneRatio = useUiStore((s) => s.splitPaneRatio);
    const setSplitPaneRatio = useUiStore((s) => s.setSplitPaneRatio);
    const splitHorizontalRatio = useUiStore((s) => s.splitHorizontalRatio);
    const setSplitHorizontalRatio = useUiStore((s) => s.setSplitHorizontalRatio);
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

    const allSessions = useAppStore((s) => s.computed.allSessions);
    const matrixLanes = useAppStore((s) => s.computed.matrixLanes);
    const projects = useAppStore((s) => s.projects);
    const worktreeMeta = useAppStore((s) => s.worktreeMeta);
    const promptPresets = useAppStore((s) => s.settings.prompt_presets ?? []);

    const rawSession = useMemo(
      () =>
        attachedAddress
          ? allSessions.find((item) => item.address === attachedAddress) ?? null
          : null,
      [allSessions, attachedAddress]
    );

    const worktreeTabs = useMemo(
      () => getWorktreeLiveSessions(allSessions, rawSession),
      [allSessions, rawSession]
    );

    const workspaceSlots = useMemo(
      () => buildWorkspaceTabSlots(worktreeTabs, tabSplitsByPrimary),
      [worktreeTabs, tabSplitsByPrimary]
    );

    const activePrimaryAddress = useMemo(
      () =>
        resolvePrimaryAddressForTab(
          worktreeTabs,
          tabSplitsByPrimary,
          attachedAddress
        ),
      [worktreeTabs, tabSplitsByPrimary, attachedAddress]
    );

    const activeSlot = useMemo(
      () =>
        activePrimaryAddress
          ? workspaceSlots.find(
              (slot) => slot.primary.address === activePrimaryAddress
            ) ?? null
          : null,
      [workspaceSlots, activePrimaryAddress]
    );

    const session = activeSlot?.primary ?? rawSession;
    const primaryStreamAddr = activeSlot?.primary.address ?? attachedAddress;
    const activeSplitShell = activeSlot?.splitShell ?? null;
    const activeSplitOpen = Boolean(activeSlot?.splitOpen && activeSplitShell);
    const activeSplitDirection: SplitDirection =
      activeSlot?.splitDirection ?? "vertical";
    const isHorizontalSplit = activeSplitDirection === "horizontal";
    const activeSplitRatio = isHorizontalSplit
      ? splitHorizontalRatio
      : splitPaneRatio;

    // Resolve the currently selected empty worktree card when attachedAddress is null
    const selectedWorktreeInfo = useMemo(() => {
      if (session || !selectedCardKey || !selectedCardKey.startsWith("wt::")) {
        return null;
      }
      for (const lane of matrixLanes) {
        for (const cell of lane.cells) {
          const key = `wt::${lane.project.id}::${normalizePath(cell.worktree.path)}`;
          if (key === selectedCardKey) {
            return { project: lane.project, worktree: cell.worktree, key };
          }
        }
      }
      return null;
    }, [session, selectedCardKey, matrixLanes]);

    const activeDisplayName = useMemo(() => {
      const wtPath = session?.worktreePath ?? selectedWorktreeInfo?.worktree.path;
      if (!wtPath) return undefined;
      return worktreeMeta[normalizePath(wtPath)]?.display_name?.trim() || undefined;
    }, [session, selectedWorktreeInfo, worktreeMeta]);

    const worktreeShellCount = useMemo(() => {
      const targetCwd = session?.worktreePath ?? selectedWorktreeInfo?.worktree.path;
      const targetProjId = session?.projectId ?? selectedWorktreeInfo?.project.id;
      if (!targetCwd) return 0;
      return countWorktreeLiveShells(allSessions, targetCwd, targetProjId);
    }, [allSessions, session, selectedWorktreeInfo]);

    const drawerRef = useRef<HTMLElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const primaryContainerRef = useRef<HTMLDivElement>(null);
    const [spawningShell, setSpawningShell] = useState(false);
    const [resizingWidth, setResizingWidth] = useState(false);
    const [resizingSplit, setResizingSplit] = useState(false);

    const handleFocusPrimary = useCallback(() => {
      setFocusedTerminalSlot("primary");
    }, [setFocusedTerminalSlot]);

    const handleFocusSplit = useCallback(() => {
      setFocusedTerminalSlot("split");
    }, [setFocusedTerminalSlot]);

    const { statusText, fitNow, focusNow, forceRefresh, getActiveChannel } =
      useXtermSession(primaryContainerRef, primaryStreamAddr, {
        keepExisting: true,
        slot: "primary",
        autoFocusOnAttach: focusedTerminalSlot !== "split",
        onFocused: handleFocusPrimary,
      });

    const isRadarMode = viewMode === "radar";

    // Re-fit primary XTerm cleanly after width, split toggle, or split ratio transitions
    useEffect(() => {
      if (!terminalDrawerOpen && !attachedAddress) return;
      const timer = setTimeout(() => fitNow(), 80);
      return () => clearTimeout(timer);
    }, [
      isRadarMode,
      radarNavWidthPx,
      terminalWidthPx,
      activeSplitOpen,
      activeSplitDirection,
      splitPaneRatio,
      splitHorizontalRatio,
      terminalDrawerOpen,
      attachedAddress,
      fitNow,
    ]);

    // Remember active primary tab per worktree
    useEffect(() => {
      if (session && primaryStreamAddr === session.address) {
        rememberCardSession(cardKeyForSession(session), session.address);
      }
    }, [session, primaryStreamAddr, rememberCardSession]);

    // Reset focus slot to primary whenever split closes
    useEffect(() => {
      if (!activeSplitOpen && focusedTerminalSlot === "split") {
        setFocusedTerminalSlot("primary");
      }
    }, [activeSplitOpen, focusedTerminalSlot, setFocusedTerminalSlot]);

    // Drag-to-resize left edge (in Radar: adjusts shared left nav width; in Queue/Zen: adjusts drawer width)
    const handleStartResizeWidth = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        e.preventDefault();
        const sectionEl = drawerRef.current;
        const parentEl = sectionEl?.parentElement;
        if (!sectionEl || !parentEl) return;

        const startX = e.clientX;
        const startNavWidth = radarNavWidthPx;
        const startDrawerWidth = sectionEl.getBoundingClientRect().width;
        const maxDrawerWidth = Math.max(
          MIN_DRAWER_WIDTH_PX,
          Math.floor(parentEl.clientWidth * MAX_DRAWER_RATIO)
        );

        setResizingWidth(true);
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";

        let rafId: number | null = null;
        let latestValue = isRadarMode ? startNavWidth : startDrawerWidth;

        const onPointerMove = (moveEv: PointerEvent) => {
          const deltaX = moveEv.clientX - startX;
          if (isRadarMode) {
            latestValue = Math.round(startNavWidth + deltaX);
          } else {
            latestValue = Math.round(
              Math.max(
                MIN_DRAWER_WIDTH_PX,
                Math.min(maxDrawerWidth, startDrawerWidth - deltaX)
              )
            );
          }
          if (rafId === null) {
            rafId = requestAnimationFrame(() => {
              rafId = null;
              if (isRadarMode) {
                setRadarNavWidthPx(latestValue);
              } else {
                setTerminalWidthPx(latestValue);
              }
            });
          }
        };

        const onPointerUp = () => {
          if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          if (isRadarMode) {
            setRadarNavWidthPx(latestValue);
          } else {
            setTerminalWidthPx(latestValue);
          }
          setResizingWidth(false);
          document.body.style.cursor = "";
          document.body.style.userSelect = "";
          window.removeEventListener("pointermove", onPointerMove);
          window.removeEventListener("pointerup", onPointerUp);
          window.removeEventListener("pointercancel", onPointerUp);
          window.removeEventListener("blur", onPointerUp);
          requestAnimationFrame(() => fitNow());
        };

        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", onPointerUp);
        window.addEventListener("pointercancel", onPointerUp);
        window.addEventListener("blur", onPointerUp);
      },
      [
        isRadarMode,
        radarNavWidthPx,
        setRadarNavWidthPx,
        setTerminalWidthPx,
        fitNow,
      ]
    );

    const handleResetWidth = useCallback(() => {
      if (isRadarMode) {
        setRadarNavWidthPx(DEFAULT_RADAR_NAV_WIDTH_PX);
      } else {
        setTerminalWidthPx(null);
      }
      requestAnimationFrame(() => fitNow());
    }, [isRadarMode, setRadarNavWidthPx, setTerminalWidthPx, fitNow]);

    // Drag-to-resize divider between Primary AI and companion Shell (vertical or horizontal)
    const handleStartResizeSplit = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        e.preventDefault();
        const bodyEl = bodyRef.current;
        if (!bodyEl) return;

        const rect = bodyEl.getBoundingClientRect();
        const horiz = isHorizontalSplit;
        const axisSpan = horiz ? rect.width : rect.height;
        if (axisSpan < 160) return;

        const applyRatio = horiz ? setSplitHorizontalRatio : setSplitPaneRatio;
        let latestRatio = horiz ? splitHorizontalRatio : splitPaneRatio;

        setResizingSplit(true);
        document.body.style.cursor = horiz ? "col-resize" : "row-resize";
        document.body.style.userSelect = "none";

        let rafId: number | null = null;

        const onPointerMove = (moveEv: PointerEvent) => {
          latestRatio = horiz
            ? (moveEv.clientX - rect.left) / rect.width
            : (moveEv.clientY - rect.top) / rect.height;
          if (rafId === null) {
            rafId = requestAnimationFrame(() => {
              rafId = null;
              applyRatio(latestRatio);
            });
          }
        };

        const onPointerUp = () => {
          if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          applyRatio(latestRatio);
          setResizingSplit(false);
          document.body.style.cursor = "";
          document.body.style.userSelect = "";
          window.removeEventListener("pointermove", onPointerMove);
          window.removeEventListener("pointerup", onPointerUp);
          window.removeEventListener("pointercancel", onPointerUp);
          window.removeEventListener("blur", onPointerUp);
          requestAnimationFrame(() => fitNow());
        };

        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", onPointerUp);
        window.addEventListener("pointercancel", onPointerUp);
        window.addEventListener("blur", onPointerUp);
      },
      [
        isHorizontalSplit,
        splitPaneRatio,
        splitHorizontalRatio,
        setSplitPaneRatio,
        setSplitHorizontalRatio,
        fitNow,
      ]
    );

    const handleResetSplitRatio = useCallback(() => {
      if (isHorizontalSplit) {
        setSplitHorizontalRatio(DEFAULT_SPLIT_HORIZONTAL_RATIO);
      } else {
        setSplitPaneRatio(DEFAULT_SPLIT_PANE_RATIO);
      }
      requestAnimationFrame(() => fitNow());
    }, [isHorizontalSplit, setSplitHorizontalRatio, setSplitPaneRatio, fitNow]);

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
        clearTabSplit,
        setSelectedAddress,
        setAttachedAddress,
        setFocusedTerminalSlot,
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

    const handleLaunchDefaultAi = useCallback(async () => {
      if (!selectedWorktreeInfo || spawningShell) return;
      const { project, worktree, key } = selectedWorktreeInfo;
      setSpawningShell(true);
      try {
        const defaultCmd = project.default_agent || "agy";
        const argv = defaultCmd.split(/\s+/).filter(Boolean);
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
      if (session) {
        const proj = session.projectId
          ? projects.find((p) => p.id === session.projectId)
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
    }, [session, selectedWorktreeInfo, projects, setLaunchTarget]);

    const handleOpenFolder = useCallback(async () => {
      const targetPath = session?.worktree?.path || session?.worktreePath;
      if (!targetPath) return;
      try {
        await openInExplorer(targetPath);
      } catch (err) {
        showToast(`폴더 열기 실패: ${String(err)}`, "error");
      }
    }, [session, showToast]);

    if (!terminalDrawerOpen && !attachedAddress) return null;

    const canSpawnInWorktree = Boolean(session?.projectId && session.worktreePath);

    const widthStyle: React.CSSProperties | undefined = isRadarMode
      ? undefined
      : terminalWidthPx
      ? { width: `${terminalWidthPx}px` }
      : { width: "50%" };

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
            fallbackTitle={selectedWorktreeInfo?.project.name}
            fallbackBranch={selectedWorktreeInfo?.worktree.branch}
            statusText={statusText}
            isRadarMode={isRadarMode}
            onForceRefresh={primaryStreamAddr ? forceRefresh : undefined}
            onOpenDiff={
              session?.projectId && session.worktree
                ? () =>
                    setDiffTarget({
                      projectId: session.projectId!,
                      worktreePath: session.worktree!.path,
                      branch: session.worktree!.branch,
                    })
                : selectedWorktreeInfo
                ? () =>
                    setDiffTarget({
                      projectId: selectedWorktreeInfo.project.id,
                      worktreePath: selectedWorktreeInfo.worktree.path,
                      branch: selectedWorktreeInfo.worktree.branch,
                    })
                : undefined
            }
            onPopout={
              primaryStreamAddr
                ? () => void popoutExternalTerminal(primaryStreamAddr)
                : undefined
            }
            onClose={closeTerminalDrawer}
          />

          {primaryStreamAddr && promptPresets.length > 0 && (
            <TerminalPresetBar
              presets={promptPresets}
              targetAddress={primaryStreamAddr}
              getActiveChannel={getActiveChannel}
              onFocusTerminal={focusNow}
              onOpenSettings={() =>
                openSettingsAt("general", "settings-prompt-presets")
              }
            />
          )}

          {primaryStreamAddr && (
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
              onCloseTab={(addr) => void handleCloseTab(addr)}
              onToggleSplit={(dir) => void handleToggleSplit(dir)}
              onOpenFolder={() => void handleOpenFolder()}
              onAddAi={handleAddAi}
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
                    defaultAgent={selectedWorktreeInfo?.project.default_agent}
                    launching={spawningShell}
                    onLaunchDefaultAi={() => void handleLaunchDefaultAi()}
                    onLaunchShell={() => void handleAddShell()}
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
                  ratioKey={activeSplitRatio}
                  onFocusSlot={handleFocusSplit}
                  onHideSplit={handleHideSplit}
                  onCloseShell={() => void handleCloseSplitShell()}
                  onUnavailable={() => clearTabSplit(primaryStreamAddr)}
                />
              </>
            )}
          </div>
        </div>
      </section>
    );
  }
);
