import { useMemo } from "react";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import { normalizePath } from "../workers/dashboardLogic";
import {
  buildWorkspaceTabSlots,
  type SplitDirection,
} from "../utils/terminalSplit";
import {
  countWorktreeLiveShells,
  getWorktreeLiveSessions,
} from "../utils/worktreeSessions";
import { selectWorktreeMatchedOpenPr } from "../utils/worktreePrBadge";
import {
  resolveTerminalHeaderPrBadge,
  selectWorktreeAuthoredReview,
} from "../utils/worktreeReviewStatus";
import type { ProjectConfig, WorktreeInfo } from "../types/domain";

interface SelectedWorktreeLookup {
  project: ProjectConfig;
  worktree: WorktreeInfo;
  key: string;
}

const drawerTabsSigCache = new WeakMap<object, Map<string, string>>();
const selectedWorktreeMapCache = new WeakMap<
  object,
  Map<string, SelectedWorktreeLookup>
>();

/**
 * Narrowly subscribes ONLY to the sessions & metadata belonging to the currently
 * attached worktree (or selected empty worktree), preventing unrelated AI session
 * previews from re-rendering the heavy AttachedTerminalDrawer.
 */
export function useDrawerWorkspaceSlots() {
  const attachedAddress = useUiStore((s) => s.attachedAddress);
  const tabSplitsByPrimary = useUiStore((s) => s.tabSplitsByPrimary);
  // Primitive signature: returns "" while live so 30ms/280ms applyBatch ticks cause 0 re-renders.
  const attachedFinishedSig = useAppStore((s) => {
    if (!attachedAddress) return "";
    const t = s.terminals[attachedAddress];
    if (!t || t.state !== "finished") return "";
    return `${t.exit_code ?? ""}\0${t.labels?.["jjdr.project"] ?? ""}\0${t.labels?.["jjdr.worktree"] ?? ""}\0${t.cwd ?? ""}\0${t.labels?.["jjdr.branch"] ?? ""}\0${t.name ?? ""}`;
  });
  const finishedMeta = useMemo(() => {
    if (!attachedFinishedSig) return null;
    const [exitRaw, rawProjId, rawWt, rawCwd, rawBranch, rawName] =
      attachedFinishedSig.split("\0");
    const parsedExit = exitRaw === "" ? null : Number(exitRaw);
    return {
      exitCode:
        parsedExit !== null && Number.isFinite(parsedExit) ? parsedExit : null,
      rawProjId: rawProjId || null,
      rawWt: rawWt || rawCwd || "",
      rawBranch: rawBranch || null,
      rawName: rawName || null,
    };
  }, [attachedFinishedSig]);
  const isAttachedFinished = finishedMeta !== null;
  const attachedExitCode = finishedMeta?.exitCode ?? null;
  const selectedCardKey = useUiStore((s) =>
    s.attachedAddress && !isAttachedFinished ? null : s.selectedCardKey
  );

  // Subscribe via a compact primitive signature with WeakMap cache on
  // `computedStructureToken` so 30ms applyBatch & 280ms preview ticks hit 100% O(1) cache.
  const worktreeTabsSig = useAppStore((s) => {
    if (!attachedAddress) return "";
    let perComputed = drawerTabsSigCache.get(s.computedStructureToken);
    if (!perComputed) {
      perComputed = new Map<string, string>();
      drawerTabsSigCache.set(s.computedStructureToken, perComputed);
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
                `${t.address}|${t.bucket}|${t.isStuck ? 1 : 0}|${t.terminal.state}|${t.terminal.status?.state ?? ""}|${t.agentLabel}|${t.queuedCount}|${t.branch}|${t.projectId ?? ""}|${t.worktreePath}|${t.worktree?.dirty_count ?? 0}|${t.worktree?.branch ?? ""}`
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

  const selectedWorktreeInfo = useAppStore((s) => {
    if (rawSession) return null;
    const rawProjId = finishedMeta?.rawProjId ?? null;
    const rawWt = finishedMeta?.rawWt ?? "";
    const derivedKey =
      rawProjId && rawWt ? `wt::${rawProjId}::${normalizePath(rawWt)}` : null;
    const targetKey =
      selectedCardKey && selectedCardKey.startsWith("wt::")
        ? selectedCardKey
        : derivedKey;
    if (!targetKey) return null;
    let lookup = selectedWorktreeMapCache.get(s.computedStructureToken);
    if (!lookup) {
      lookup = new Map<string, SelectedWorktreeLookup>();
      for (const lane of s.computed.matrixLanes) {
        for (const cell of lane.cells) {
          const key = `wt::${lane.project.id}::${normalizePath(cell.worktree.path)}`;
          lookup.set(key, { project: lane.project, worktree: cell.worktree, key });
        }
      }
      selectedWorktreeMapCache.set(s.computedStructureToken, lookup);
    }
    return lookup.get(targetKey) ?? (derivedKey ? lookup.get(derivedKey) ?? null : null);
  });

  const workspaceSlots = useMemo(
    () => buildWorkspaceTabSlots(worktreeTabs, tabSplitsByPrimary),
    [worktreeTabs, tabSplitsByPrimary]
  );

  const activePrimaryAddress = useMemo(() => {
    if (!attachedAddress) return null;
    for (const slot of workspaceSlots) {
      if (slot.primary.address === attachedAddress) return slot.primary.address;
      if (slot.splitShell?.address === attachedAddress) return slot.primary.address;
    }
    return attachedAddress;
  }, [workspaceSlots, attachedAddress]);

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

  const activeWtPath =
    session?.worktreePath ??
    selectedWorktreeInfo?.worktree.path ??
    (finishedMeta?.rawWt || null);
  const activeProjectId =
    session?.projectId ??
    selectedWorktreeInfo?.project.id ??
    finishedMeta?.rawProjId ??
    null;
  const activeProjectName =
    session?.projectName ?? selectedWorktreeInfo?.project.name ?? null;
  const activeBranch =
    session?.branch ??
    session?.worktree?.branch ??
    selectedWorktreeInfo?.worktree.branch ??
    finishedMeta?.rawBranch ??
    null;
  const finishedFallbackTitle = finishedMeta
    ? finishedMeta.rawName || attachedAddress || undefined
    : undefined;
  const activeIsMain = Boolean(
    session?.worktree?.is_main ?? selectedWorktreeInfo?.worktree.is_main
  );
  const activeNormWtPath = activeWtPath ? normalizePath(activeWtPath) : null;

  const activeCardMeta = useAppStore((s) =>
    activeNormWtPath ? s.worktreeMeta[activeNormWtPath] : undefined
  );
  const activeDisplayName = activeCardMeta?.display_name?.trim() || undefined;
  const activeAutoReviewJob = useAppStore((s) =>
    activeNormWtPath ? s.autoReviewJobsByWorktree[activeNormWtPath] ?? null : null
  );
  const activeMatchedOpenPr = useAppStore((s) =>
    selectWorktreeMatchedOpenPr(
      activeIsMain,
      activeProjectId,
      activeBranch,
      activeCardMeta,
      s.myOpenPrs,
      s.myOpenPrByProjectBranch
    )
  );
  const activeAutoMission = useAppStore((s) =>
    activeNormWtPath ? s.autoMissionByWorktree[activeNormWtPath] : undefined
  );
  const activeProject = useAppStore((s) =>
    activeProjectId
      ? s.projects.find((p) => p.id === activeProjectId) ?? null
      : null
  );
  const activeAuthoredReview = useAppStore((s) =>
    selectWorktreeAuthoredReview(s, {
      isMain: activeIsMain,
      isAutoReview: Boolean(activeAutoReviewJob),
      project: activeProject,
      branch: activeBranch,
      prNumber:
        activeCardMeta?.pr_number ??
        (activeCardMeta?.pr_badge_hidden
          ? null
          : activeMatchedOpenPr?.pr_number ??
            activeAutoMission?.prNumber ??
            null),
      prUrl:
        activeCardMeta?.pr_url ??
        activeMatchedOpenPr?.pr_url ??
        activeAutoMission?.prUrl ??
        null,
      expectedRepoUrl: activeMatchedOpenPr?.repo_url ?? null,
    })
  );

  const activePrBadge = useMemo(
    () =>
      resolveTerminalHeaderPrBadge({
        isMain: activeIsMain,
        projectId: activeProjectId,
        worktreePath: activeWtPath,
        cardMeta: activeCardMeta,
        matchedOpenPr: activeMatchedOpenPr,
        autoReviewJob: activeAutoReviewJob,
        autoMission: activeAutoMission,
        authoredReview: activeAuthoredReview,
      }),
    [
      activeIsMain,
      activeProjectId,
      activeWtPath,
      activeCardMeta,
      activeMatchedOpenPr,
      activeAutoReviewJob,
      activeAutoMission,
      activeAuthoredReview,
    ]
  );

  const worktreeShellCount = useMemo(() => {
    if (!activeWtPath) return 0;
    return countWorktreeLiveShells(worktreeTabs, activeWtPath, activeProjectId);
  }, [worktreeTabs, activeWtPath, activeProjectId]);

  return {
    attachedAddress,
    isAttachedFinished,
    attachedExitCode,
    finishedFallbackTitle,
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
    activePrBadge,
    activeProjectId,
    activeProjectName,
    activeWtPath,
    activeBranch,
    worktreeShellCount,
  };
}
