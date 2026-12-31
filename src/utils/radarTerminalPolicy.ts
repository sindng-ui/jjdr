import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import type { SelectCardAndAttachPatch } from "../store/uiStoreTypes";
import type {
  EnrichedSession,
  MatrixProjectLane,
  TerminalInfo,
} from "../types/domain";
import { isPlainShellTerminal, normalizePath } from "../workers/dashboardLogic";
import type { RadarAutoReviewItem } from "./radarAutoReview";
import {
  findLiveTerminalForWorktree,
  type AttachedDetachOutcome,
} from "./worktreeLaunchGuard";
import {
  isPlainShellSession,
  pickPreferredWorktreeSession,
} from "./worktreeSessions";

export interface RadarCardTarget {
  key: string;
  addr: string | null;
  isLive: boolean;
  projectId: string | null;
  worktreePath: string | null;
}

export interface ResolveRadarCardLiveAddressInput {
  preferredSession?: EnrichedSession | null;
  fallbackSession?: EnrichedSession | null;
  terminals: Record<string, TerminalInfo>;
  worktreePath?: string | null;
  projectId?: string | null;
  preferredAddress?: string | null;
}

function isRawAddressLive(
  terminals: Record<string, TerminalInfo>,
  addr: string | null | undefined
): addr is string {
  if (!addr) return false;
  const raw = terminals[addr];
  return Boolean(raw && raw.state === "live");
}

function isSessionLive(
  session: EnrichedSession | null | undefined,
  terminals: Record<string, TerminalInfo>
): boolean {
  if (!session || session.terminal.state !== "live") return false;
  const raw = terminals[session.address];
  return Boolean(raw && raw.state === "live");
}

/**
 * Single-pass O(T) index of live non-standalone terminals keyed by normalized worktree path.
 * Eliminates O(W * T) nested terminal scans across Radar policy helpers.
 */
function indexLiveTerminalsByWorktree(
  terminals: Record<string, TerminalInfo>,
  excludeAddresses?: ReadonlySet<string>
): Map<string, TerminalInfo[]> {
  const byWt = new Map<string, TerminalInfo[]>();
  for (const term of Object.values(terminals)) {
    if (!term || term.state !== "live") continue;
    if (excludeAddresses?.has(term.address)) continue;
    if (term.labels?.["jjdr.role"] === "standalone_shell") continue;
    const labelWt = term.labels?.["jjdr.worktree"]
      ? normalizePath(term.labels["jjdr.worktree"])
      : "";
    const cwdWt = term.cwd ? normalizePath(term.cwd) : "";
    if (labelWt) {
      const list = byWt.get(labelWt);
      if (list) list.push(term);
      else byWt.set(labelWt, [term]);
    }
    if (cwdWt && cwdWt !== labelWt) {
      const list = byWt.get(cwdWt);
      if (list) list.push(term);
      else byWt.set(cwdWt, [term]);
    }
  }
  return byWt;
}

function pickIndexedLiveTerminal(
  byWt: Map<string, TerminalInfo[]>,
  normWt: string,
  projectId: string | null,
  preferredAddress?: string | null
): TerminalInfo | null {
  const candidates = byWt.get(normWt);
  if (!candidates || candidates.length === 0) return null;
  const filtered = projectId
    ? candidates.filter((t) => {
        const labeledProj = t.labels?.["jjdr.project"];
        return !labeledProj || labeledProj === projectId;
      })
    : candidates;
  if (filtered.length === 0) return null;
  if (preferredAddress) {
    const exact = filtered.find((t) => t.address === preferredAddress);
    if (exact) return exact;
  }
  let bestAi: TerminalInfo | null = null;
  let bestAny: TerminalInfo | null = null;
  const isEarlier = (a: TerminalInfo, b: TerminalInfo) => {
    const diff = (a.created_ms || 0) - (b.created_ms || 0);
    return diff !== 0 ? diff < 0 : a.address.localeCompare(b.address) < 0;
  };
  for (const term of filtered) {
    if (!bestAny || isEarlier(term, bestAny)) bestAny = term;
    if (!isPlainShellTerminal(term) && (!bestAi || isEarlier(term, bestAi))) {
      bestAi = term;
    }
  }
  return bestAi ?? bestAny;
}

/**
 * Resolves the live terminal address for a Radar worktree card with a 0ms fallback
 * to the raw `terminals` map so worker recompute lag never flashes Standby Glance.
 */
export function resolveRadarCardLiveAddress(
  input: ResolveRadarCardLiveAddressInput
): string | null {
  const {
    preferredSession,
    fallbackSession,
    terminals,
    worktreePath,
    projectId,
    preferredAddress,
  } = input;

  if (preferredSession && isSessionLive(preferredSession, terminals)) {
    return preferredSession.address;
  }
  if (fallbackSession && isSessionLive(fallbackSession, terminals)) {
    return fallbackSession.address;
  }
  if (worktreePath) {
    const raw = findLiveTerminalForWorktree(terminals, worktreePath, {
      projectId: projectId ?? null,
      preferredAddress:
        preferredAddress ??
        preferredSession?.address ??
        fallbackSession?.address ??
        null,
    });
    if (raw) return raw.address;
  }
  return null;
}

export interface BuildRadarSelectionPatchInput {
  cardKey: string;
  liveAddress: string | null;
  preferTerminal: boolean;
  focusTerminal?: boolean;
}

/**
 * Builds the atomic `selectCardAndAttach` patch under the Terminal-First Radar policy:
 * - Live target + `preferTerminal`: attach immediately & remember tab
 * - Standby target + `preferTerminal`: close drawer (unpinned) to show RadarGlanceStage
 * - `!preferTerminal` (opt-in pinned Glance keyboard skim): update selection only
 */
export function buildRadarSelectionPatch(
  input: BuildRadarSelectionPatchInput
): SelectCardAndAttachPatch {
  const { cardKey, liveAddress, preferTerminal, focusTerminal } = input;
  if (preferTerminal && liveAddress) {
    return {
      cardKey,
      address: liveAddress,
      attach: true,
      remember: true,
      ...(focusTerminal ? { focusTerminal: true } : {}),
    };
  }
  if (preferTerminal) {
    return {
      cardKey,
      address: null,
      closeDrawer: true,
    };
  }
  return {
    cardKey,
    address: liveAddress,
  };
}

export interface PickInitialRadarCardInput {
  autoReviewItems: RadarAutoReviewItem[];
  userLanes: MatrixProjectLane[];
  unassigned: EnrichedSession[];
  rootCardMode: string;
  terminals: Record<string, TerminalInfo>;
  lastSessionByCardKey: Record<string, string>;
}

/**
 * Selects the initial Radar card on entry or project-filter reset,
 * prioritizing the first card with a live session so Radar opens directly into a live terminal.
 */
export function pickInitialRadarCard(
  input: PickInitialRadarCardInput
): RadarCardTarget | null {
  const {
    autoReviewItems,
    userLanes,
    unassigned,
    rootCardMode,
    terminals,
    lastSessionByCardKey,
  } = input;

  let firstAny: RadarCardTarget | null = null;
  const liveByWt = indexLiveTerminalsByWorktree(terminals);

  const inspectCandidate = (target: RadarCardTarget): RadarCardTarget | null => {
    if (!firstAny) firstAny = target;
    return target.isLive ? target : null;
  };

  for (const item of autoReviewItems) {
    const normWt = normalizePath(item.cell.worktree.path);
    const key = `wt::${item.project.id}::${normWt}`;
    const preferred = pickPreferredWorktreeSession(
      item.cell.sessions,
      lastSessionByCardKey[key]
    );
    const liveAddr =
      (preferred && isSessionLive(preferred, terminals)
        ? preferred.address
        : null) ??
      (item.cell.sessions[0] && isSessionLive(item.cell.sessions[0], terminals)
        ? item.cell.sessions[0].address
        : null) ??
      pickIndexedLiveTerminal(
        liveByWt,
        normWt,
        item.project.id,
        lastSessionByCardKey[key] ?? preferred?.address ?? null
      )?.address ??
      null;
    const hit = inspectCandidate({
      key,
      addr: liveAddr ?? preferred?.address ?? item.cell.sessions[0]?.address ?? null,
      isLive: Boolean(liveAddr),
      projectId: item.project.id,
      worktreePath: item.cell.worktree.path,
    });
    if (hit) return hit;
  }

  for (const lane of userLanes) {
    if (lane.cells.length === 0) continue;
    const orderedCells =
      rootCardMode !== "card"
        ? [
            ...lane.cells.filter((c) => !c.worktree.is_main),
            ...lane.cells.filter((c) => c.worktree.is_main),
          ]
        : lane.cells;
    for (const cell of orderedCells) {
      const normWt = normalizePath(cell.worktree.path);
      const key = `wt::${lane.project.id}::${normWt}`;
      const preferred = pickPreferredWorktreeSession(
        cell.sessions,
        lastSessionByCardKey[key]
      );
      const liveAddr =
        (preferred && isSessionLive(preferred, terminals)
          ? preferred.address
          : null) ??
        (cell.sessions[0] && isSessionLive(cell.sessions[0], terminals)
          ? cell.sessions[0].address
          : null) ??
        pickIndexedLiveTerminal(
          liveByWt,
          normWt,
          lane.project.id,
          lastSessionByCardKey[key] ?? preferred?.address ?? null
        )?.address ??
        null;
      const hit = inspectCandidate({
        key,
        addr: liveAddr ?? preferred?.address ?? cell.sessions[0]?.address ?? null,
        isLive: Boolean(liveAddr),
        projectId: lane.project.id,
        worktreePath: cell.worktree.path,
      });
      if (hit) return hit;
    }
  }

  for (const ext of unassigned) {
    const isLive = isSessionLive(ext, terminals);
    const hit = inspectCandidate({
      key: `ext::${ext.address}`,
      addr: ext.address,
      isLive,
      projectId: null,
      worktreePath: ext.worktreePath || null,
    });
    if (hit) return hit;
  }

  return firstAny;
}

export interface ResolveRadarEntrySyncInput {
  selectedCardKey: string | null;
  selectedProjectId: string | null;
  isDrawerOpen: boolean;
  attachedAddress?: string | null;
  isHealthConnected?: boolean;
  radarGlancePinned: boolean;
  allowAutoAttachSelected?: boolean;
  initialCard: RadarCardTarget | null;
  autoReviewItems: RadarAutoReviewItem[];
  userLanes: MatrixProjectLane[];
  unassigned: EnrichedSession[];
  terminals: Record<string, TerminalInfo>;
  lastSessionByCardKey: Record<string, string>;
}

function resolveLiveAddressForCardKey(
  cardKey: string,
  input: Pick<
    ResolveRadarEntrySyncInput,
    | "autoReviewItems"
    | "userLanes"
    | "unassigned"
    | "terminals"
    | "lastSessionByCardKey"
  >
): string | null {
  const {
    autoReviewItems,
    userLanes,
    unassigned,
    terminals,
    lastSessionByCardKey,
  } = input;

  if (cardKey.startsWith("ext::")) {
    const addr = cardKey.slice("ext::".length);
    const ext = unassigned.find((s) => s.address === addr) ?? null;
    if (ext && isSessionLive(ext, terminals)) return ext.address;
    return isRawAddressLive(terminals, addr) ? addr : null;
  }

  for (const item of autoReviewItems) {
    const key = `wt::${item.project.id}::${normalizePath(item.cell.worktree.path)}`;
    if (key !== cardKey) continue;
    const preferred = pickPreferredWorktreeSession(
      item.cell.sessions,
      lastSessionByCardKey[key]
    );
    return resolveRadarCardLiveAddress({
      preferredSession: preferred,
      fallbackSession: item.cell.sessions[0] ?? null,
      terminals,
      worktreePath: item.cell.worktree.path,
      projectId: item.project.id,
      preferredAddress: lastSessionByCardKey[key] ?? null,
    });
  }

  for (const lane of userLanes) {
    for (const cell of lane.cells) {
      const key = `wt::${lane.project.id}::${normalizePath(cell.worktree.path)}`;
      if (key !== cardKey) continue;
      const preferred = pickPreferredWorktreeSession(
        cell.sessions,
        lastSessionByCardKey[key]
      );
      return resolveRadarCardLiveAddress({
        preferredSession: preferred,
        fallbackSession: cell.sessions[0] ?? null,
        terminals,
        worktreePath: cell.worktree.path,
        projectId: lane.project.id,
        preferredAddress: lastSessionByCardKey[key] ?? null,
      });
    }
  }

  return null;
}

/**
 * Computes the entry/filter sync patch when Radar becomes active or the project filter changes.
 * Always respects explicit opt-in Glance (`radarGlancePinned === true`).
 */
export function resolveRadarEntrySyncPatch(
  input: ResolveRadarEntrySyncInput
): SelectCardAndAttachPatch | null {
  const {
    selectedCardKey,
    selectedProjectId,
    isDrawerOpen,
    attachedAddress,
    isHealthConnected = true,
    radarGlancePinned,
    allowAutoAttachSelected = true,
    initialCard,
    autoReviewItems,
    userLanes,
    unassigned,
    terminals,
    lastSessionByCardKey,
  } = input;

  // Heal stale/evicted attachedAddress restored from savedBoardFocus after >5m GC while away
  if (
    isDrawerOpen &&
    attachedAddress &&
    isHealthConnected &&
    !(attachedAddress in terminals)
  ) {
    if (selectedCardKey) {
      const sameCardLive = resolveLiveAddressForCardKey(selectedCardKey, input);
      if (sameCardLive) {
        return buildRadarSelectionPatch({
          cardKey: selectedCardKey,
          liveAddress: sameCardLive,
          preferTerminal: true,
        });
      }
    }
    const allLanes: MatrixProjectLane[] =
      autoReviewItems.length > 0
        ? [
            ...autoReviewItems.map((it) => ({
              project: it.project,
              cells: [it.cell],
            })),
            ...userLanes,
          ]
        : userLanes;
    const fallback = findFallbackLiveRadarTarget({
      matrixLanes: allLanes,
      unassignedSessions: unassigned,
      terminals,
      lastSessionByCardKey,
      excludeAddresses: new Set([attachedAddress]),
      preferredProjectId: selectedProjectId,
    });
    if (fallback) {
      return buildRadarSelectionPatch({
        cardKey: fallback.cardKey,
        liveAddress: fallback.address,
        preferTerminal: true,
      });
    }
    return {
      cardKey: selectedCardKey ?? initialCard?.key ?? null,
      address: null,
      closeDrawer: true,
    };
  }

  if (radarGlancePinned) return null;

  const staleForProjectFilter = Boolean(
    selectedProjectId &&
      selectedCardKey &&
      selectedCardKey.startsWith("wt::") &&
      !selectedCardKey.startsWith(`wt::${selectedProjectId}::`)
  );

  if (!selectedCardKey || staleForProjectFilter) {
    if (!initialCard) return null;
    return buildRadarSelectionPatch({
      cardKey: initialCard.key,
      liveAddress: initialCard.isLive ? initialCard.addr : null,
      preferTerminal: true,
    });
  }

  if (!isDrawerOpen && allowAutoAttachSelected) {
    const liveAddress = resolveLiveAddressForCardKey(selectedCardKey, input);
    if (liveAddress) {
      return buildRadarSelectionPatch({
        cardKey: selectedCardKey,
        liveAddress,
        preferTerminal: true,
      });
    }
  }

  return null;
}

export interface FindFallbackLiveRadarTargetInput {
  matrixLanes: MatrixProjectLane[];
  unassignedSessions: EnrichedSession[];
  terminals: Record<string, TerminalInfo>;
  lastSessionByCardKey: Record<string, string>;
  excludeNormPaths?: ReadonlySet<string>;
  excludeAddresses?: ReadonlySet<string>;
  preferredProjectId?: string | null;
}

/**
 * Finds the best remaining live Radar target after a worktree teardown or terminal removal,
 * preferring the same project, actionable/running sessions, and AI over plain shell.
 */
export function findFallbackLiveRadarTarget(
  input: FindFallbackLiveRadarTargetInput
): { cardKey: string; address: string } | null {
  const {
    matrixLanes,
    unassignedSessions,
    terminals,
    lastSessionByCardKey,
    excludeNormPaths,
    excludeAddresses,
    preferredProjectId,
  } = input;

  let best: { cardKey: string; address: string; score: number } | null = null;
  const liveByWt = indexLiveTerminalsByWorktree(terminals, excludeAddresses);

  for (const lane of matrixLanes) {
    for (const cell of lane.cells) {
      const normWt = normalizePath(cell.worktree.path);
      if (excludeNormPaths?.has(normWt)) continue;
      const cardKey = `wt::${lane.project.id}::${normWt}`;
      const eligible = cell.sessions.filter(
        (s) =>
          !excludeAddresses?.has(s.address) &&
          isSessionLive(s, terminals)
      );
      const picked = pickPreferredWorktreeSession(
        eligible,
        lastSessionByCardKey[cardKey]
      );
      const rawFallback = picked
        ? null
        : pickIndexedLiveTerminal(
            liveByWt,
            normWt,
            lane.project.id,
            lastSessionByCardKey[cardKey] ?? null
          );
      const addr: string | null = picked?.address ?? rawFallback?.address ?? null;
      if (!addr) continue;
      let score = 0;
      if (preferredProjectId && lane.project.id === preferredProjectId) {
        score += 1000;
      }
      if (
        picked &&
        (picked.bucket === "needs_you" ||
          picked.bucket === "ready" ||
          picked.bucket === "running")
      ) {
        score += 100;
      }
      if (
        (picked && !isPlainShellSession(picked)) ||
        (rawFallback && !isPlainShellTerminal(rawFallback))
      ) {
        score += 10;
      }
      if (!best || score > best.score) {
        best = { cardKey, address: addr, score };
      }
    }
  }

  for (const ext of unassignedSessions) {
    if (excludeAddresses?.has(ext.address)) continue;
    if (!isSessionLive(ext, terminals)) continue;
    let score = 0;
    if (
      ext.bucket === "needs_you" ||
      ext.bucket === "ready" ||
      ext.bucket === "running"
    ) {
      score += 100;
    }
    if (!isPlainShellSession(ext)) {
      score += 10;
    }
    if (!best || score > best.score) {
      best = { cardKey: `ext::${ext.address}`, address: ext.address, score };
    }
  }

  return best ? { cardKey: best.cardKey, address: best.address } : null;
}

/**
 * Applies `resolveAttachedDetachOutcome` onto `useUiStore`:
 * - `keep` / `keep_finished`: keeps current terminal mounted (finished shows banner + last output)
 * - `switch`: switches to live sibling tab in same worktree
 * - `close_drawer` / `detach`: in Radar mode smoothly falls back to another live worktree,
 *   showing Fleet Overview Glance only when zero live sessions remain.
 */
export function applyAttachedDetachOutcome(opts: {
  outcome: AttachedDetachOutcome;
  curAttached: string;
  prevTerminal: TerminalInfo | null;
}): void {
  const { outcome, curAttached, prevTerminal } = opts;
  if (outcome.action === "keep" || outcome.action === "keep_finished") {
    return;
  }
  const ui = useUiStore.getState();
  if (outcome.action === "switch") {
    ui.setSelectedAddress(outcome.address);
    ui.setAttachedAddress(outcome.address);
    return;
  }
  if (ui.viewMode === "radar" && !ui.docTerminalSplitMode) {
    const app = useAppStore.getState();
    const excludeAddresses = new Set<string>([curAttached]);
    const excludeNormPaths = new Set<string>(Object.keys(app.removingWorktreePaths));
    if (outcome.action === "close_drawer" && prevTerminal) {
      const wt = prevTerminal.labels?.["jjdr.worktree"] || prevTerminal.cwd;
      if (wt) excludeNormPaths.add(normalizePath(wt));
    }
    const fallback = findFallbackLiveRadarTarget({
      matrixLanes: app.computed.matrixLanes,
      unassignedSessions: app.computed.unassignedSessions,
      terminals: app.terminals,
      lastSessionByCardKey: ui.lastSessionByCardKey,
      excludeNormPaths,
      excludeAddresses,
      preferredProjectId: prevTerminal?.labels?.["jjdr.project"] ?? null,
    });
    if (fallback) {
      ui.selectCardAndAttach({
        cardKey: fallback.cardKey,
        address: fallback.address,
        attach: true,
        remember: true,
      });
    } else {
      ui.closeTerminalDrawer();
    }
    return;
  }
  if (outcome.action === "close_drawer") {
    ui.closeTerminalDrawer();
  } else {
    ui.setAttachedAddress(null);
  }
}
