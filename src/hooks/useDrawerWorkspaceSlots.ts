import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import { normalizePath } from "../workers/dashboardLogic";
import {
  buildWorkspaceTabSlots,
  resolvePrimaryAddressForTab,
  type SplitDirection,
} from "../utils/terminalSplit";
import {
  countWorktreeLiveShells,
  getWorktreeLiveSessions,
} from "../utils/worktreeSessions";

/**
 * Narrowly subscribes ONLY to the sessions & metadata belonging to the currently
 * attached worktree (or selected empty worktree), preventing unrelated AI session
 * previews from re-rendering the heavy AttachedTerminalDrawer.
 */
export function useDrawerWorkspaceSlots() {
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const selectedCardKey = useUiStore((s) => s.selectedCardKey);
  const tabSplitsByPrimary = useUiStore((s) => s.tabSplitsByPrimary);

  const worktreeTabs = useAppStore(
    useShallow((s) => {
      if (!attachedAddress) return [];
      const all = s.computed.allSessions;
      const raw = all.find((item) => item.address === attachedAddress) ?? null;
      return getWorktreeLiveSessions(all, raw);
    })
  );

  const rawSession = useMemo(
    () =>
      attachedAddress
        ? worktreeTabs.find((item) => item.address === attachedAddress) ?? null
        : null,
    [worktreeTabs, attachedAddress]
  );

  const selectedWorktreeInfo = useAppStore(
    useShallow((s) => {
      if (rawSession || !selectedCardKey || !selectedCardKey.startsWith("wt::")) {
        return null;
      }
      for (const lane of s.computed.matrixLanes) {
        for (const cell of lane.cells) {
          const key = `wt::${lane.project.id}::${normalizePath(cell.worktree.path)}`;
          if (key === selectedCardKey) {
            return { project: lane.project, worktree: cell.worktree, key };
          }
        }
      }
      return null;
    })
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

  const activeWtPath = session?.worktreePath ?? selectedWorktreeInfo?.worktree.path ?? null;
  const activeProjectId = session?.projectId ?? selectedWorktreeInfo?.project.id ?? null;

  const activeDisplayName = useAppStore((s) => {
    if (!activeWtPath) return undefined;
    return s.worktreeMeta[normalizePath(activeWtPath)]?.display_name?.trim() || undefined;
  });

  const worktreeShellCount = useMemo(() => {
    if (!activeWtPath) return 0;
    return countWorktreeLiveShells(worktreeTabs, activeWtPath, activeProjectId);
  }, [worktreeTabs, activeWtPath, activeProjectId]);

  return {
    attachedAddress,
    tabSplitsByPrimary,
    worktreeTabs,
    workspaceSlots,
    session,
    primaryStreamAddr,
    activeSplitShell,
    activeSplitOpen,
    activeSplitDirection,
    selectedWorktreeInfo,
    activeDisplayName,
    worktreeShellCount,
  };
}
