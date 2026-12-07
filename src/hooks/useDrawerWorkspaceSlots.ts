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

type ComputedSnapshot = ReturnType<typeof useAppStore.getState>["computed"];
const drawerTabsSigCache = new WeakMap<ComputedSnapshot, Map<string, string>>();

/**
 * Narrowly subscribes ONLY to the sessions & metadata belonging to the currently
 * attached worktree (or selected empty worktree), preventing unrelated AI session
 * previews from re-rendering the heavy AttachedTerminalDrawer.
 */
export function useDrawerWorkspaceSlots() {
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const selectedCardKey = useUiStore((s) => s.selectedCardKey);
  const tabSplitsByPrimary = useUiStore((s) => s.tabSplitsByPrimary);

  // Subscribe via a compact primitive signature with WeakMap cache on `computed`
  // so 30ms applyBatch ticks hit O(1) cache and 280ms preview ticks never re-render the drawer.
  const worktreeTabsSig = useAppStore((s) => {
    if (!attachedAddress) return "";
    let perComputed = drawerTabsSigCache.get(s.computed);
    if (!perComputed) {
      perComputed = new Map<string, string>();
      drawerTabsSigCache.set(s.computed, perComputed);
    }
    const cached = perComputed.get(attachedAddress);
    if (cached !== undefined) return cached;
    const all = s.computed.allSessions;
    const raw = all.find((item) => item.address === attachedAddress) ?? null;
    const tabs = getWorktreeLiveSessions(all, raw);
    const sig =
      tabs.length === 0
        ? ""
        : tabs
            .map(
              (t) =>
                `${t.address}|${t.bucket}|${t.isStuck ? 1 : 0}|${t.terminal.state}|${t.terminal.status?.state ?? ""}|${t.terminal.status?.msg ?? ""}|${t.terminal.title}|${t.terminal.turn}|${t.agentLabel}|${t.queuedCount}|${t.branch}|${t.projectId ?? ""}|${t.worktreePath}|${t.worktree?.dirty_count ?? 0}|${t.worktree?.branch ?? ""}`
            )
            .join("\n");
    perComputed.set(attachedAddress, sig);
    return sig;
  });

  const worktreeTabs = useMemo(() => {
    if (!attachedAddress || !worktreeTabsSig) return [];
    const all = useAppStore.getState().computed.allSessions;
    const raw = all.find((item) => item.address === attachedAddress) ?? null;
    return getWorktreeLiveSessions(all, raw);
  }, [attachedAddress, worktreeTabsSig]);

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
