import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import { normalizePath } from "../workers/dashboardLogic";
import { findFallbackLiveRadarTarget } from "./radarTerminalPolicy";

export interface RemovedWorktreeTarget {
  projectId: string;
  worktreePath: string;
  terminalAddresses?: string[];
}

/**
 * Atomically cleans up all UI references (drawer, selected card/address, split shells,
 * keyboard grab state) belonging to one or more worktrees being torn down.
 * Returns the deduplicated list of all terminal addresses belonging to those worktrees.
 */
export function cleanupUiForRemovedWorktrees(
  targets: RemovedWorktreeTarget[]
): string[] {
  if (targets.length === 0) return [];

  const app = useAppStore.getState();
  const ui = useUiStore.getState();

  const normPaths = new Set<string>();
  const cardKeys = new Set<string>();
  const addrSet = new Set<string>();

  for (const t of targets) {
    const normWt = normalizePath(t.worktreePath);
    if (normWt) {
      normPaths.add(normWt);
      cardKeys.add(`wt::${t.projectId}::${normWt}`);
    }
    if (t.terminalAddresses) {
      for (const a of t.terminalAddresses) {
        if (a) addrSet.add(a);
      }
    }
  }

  // Also include any live/known terminals matching the worktree path (e.g. newly spawned or split shells)
  for (const term of Object.values(app.terminals)) {
    const labelWt = normalizePath(term.labels?.["jjdr.worktree"] ?? "");
    const cwdWt = normalizePath(term.cwd ?? "");
    if ((labelWt && normPaths.has(labelWt)) || (cwdWt && normPaths.has(cwdWt))) {
      addrSet.add(term.address);
    }
  }

  // Include paired split shells mapped to any of those primary addresses
  for (const [primaryAddr, entry] of Object.entries(ui.tabSplitsByPrimary)) {
    if (addrSet.has(primaryAddr) && entry?.shellAddress) {
      addrSet.add(entry.shellAddress);
    }
  }

  const selectedCardMatches =
    Boolean(ui.selectedCardKey) && cardKeys.has(ui.selectedCardKey!);
  const attachedMatches =
    Boolean(ui.attachedAddress) && addrSet.has(ui.attachedAddress!);

  // Remove all torn-down Flow worktrees atomically and close Alt+W Flow Workspace if active
  const flowStore = useFlowStore.getState();
  const activeFlowWs = flowStore.activeFlowWorkspace;
  const activeFlowMatches = Boolean(
    activeFlowWs && normPaths.has(normalizePath(activeFlowWs.worktreePath))
  );
  const returnZenAfterTeardown = Boolean(
    activeFlowMatches && activeFlowWs?.returnToZenInbox
  );

  const uiPatch: Partial<ReturnType<typeof useUiStore.getState>> = {};
  let switchedToFallback = false;
  if (attachedMatches || (selectedCardMatches && ui.terminalDrawerOpen)) {
    if (ui.viewMode === "radar" && !ui.docTerminalSplitMode && !activeFlowMatches) {
      const fallback = findFallbackLiveRadarTarget({
        matrixLanes: app.computed.matrixLanes,
        unassignedSessions: app.computed.unassignedSessions,
        terminals: app.terminals,
        lastSessionByCardKey: ui.lastSessionByCardKey,
        excludeNormPaths: normPaths,
        excludeAddresses: addrSet,
        preferredProjectId: targets[0]?.projectId ?? null,
      });
      if (fallback) {
        uiPatch.selectedCardKey = fallback.cardKey;
        uiPatch.selectedAddress = fallback.address;
        uiPatch.attachedAddress = fallback.address;
        uiPatch.terminalDrawerOpen = true;
        uiPatch.radarGlancePinned = false;
        switchedToFallback = true;
      } else {
        uiPatch.attachedAddress = null;
        uiPatch.terminalDrawerOpen = false;
        uiPatch.radarGlancePinned = false;
      }
    } else {
      uiPatch.attachedAddress = null;
      uiPatch.terminalDrawerOpen = false;
    }
  }
  if (!switchedToFallback) {
    if (ui.selectedAddress && addrSet.has(ui.selectedAddress)) {
      uiPatch.selectedAddress = null;
    }
    if (selectedCardMatches) {
      uiPatch.selectedCardKey = null;
    }
  }
  if (ui.cardGrabState && cardKeys.has(ui.cardGrabState.sourceKey)) {
    uiPatch.cardGrabState = null;
  }

  if (normPaths.size > 0) {
    flowStore.removeFlows(Array.from(normPaths));
  }
  if (activeFlowMatches) {
    uiPatch.docTerminalSplitMode = false;
    uiPatch.markdownViewerTarget = null;
    uiPatch.codeViewerTarget = null;
  }

  if (Object.keys(uiPatch).length > 0) {
    useUiStore.setState(uiPatch);
  }
  if (returnZenAfterTeardown) {
    useUiStore.getState().returnToZenInbox();
  }

  // Batch-prune any split shell mappings tied to removed terminals (1 store update + 1 localStorage write)
  const removedAddrs = Array.from(addrSet);
  if (removedAddrs.length > 0) {
    ui.pruneTabSplits(removedAddrs);
  }

  return removedAddrs;
}
