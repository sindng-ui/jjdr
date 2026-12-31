import type {
  EnrichedSession,
  StateBatchPayload,
  TerminalInfo,
} from "../types/domain";
import type { ViewMode } from "../store/uiStoreTypes";
import {
  isPlainShellTerminal,
  normalizePath,
} from "../workers/dashboardLogic";
import { getWorktreeLiveSessions } from "./worktreeSessions";

const PLAIN_SHELL_BINS = new Set([
  "",
  "shell",
  "pwsh",
  "powershell",
  "cmd",
  "bash",
  "zsh",
  "sh",
  "fish",
]);

function normalizeAgentBin(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? raw;
  return base.replace(/\.(exe|cmd|bat)$/i, "").trim().toLowerCase();
}

function isPlainShellToken(raw: string | undefined): boolean {
  return PLAIN_SHELL_BINS.has(normalizeAgentBin(raw ?? ""));
}

function sanitizeAgentArgvTokens(rawTokens: readonly string[] | undefined): string[] {
  if (!Array.isArray(rawTokens) || rawTokens.length === 0) return [];
  const tokens: string[] = [];
  for (const item of rawTokens) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    tokens.push(trimmed);
  }
  return tokens;
}

export interface FindLiveTerminalOptions {
  projectId?: string | null;
  preferredAddress?: string | null;
  aiOnly?: boolean;
  excludeAddress?: string | null;
}

/**
 * Queries the raw `useAppStore.getState().terminals` map directly so auto-launch
 * paths never spawn duplicate AI tabs during 80ms–1s dashboardWorker delays or
 * stale DOM card attributes.
 */
export function findLiveTerminalForWorktree(
  terminals: Record<string, TerminalInfo>,
  worktreePath: string,
  opts?: FindLiveTerminalOptions
): TerminalInfo | null {
  const targetNorm = normalizePath(worktreePath);
  if (!targetNorm) return null;

  const projectId = opts?.projectId ?? null;
  const preferredAddress = opts?.preferredAddress ?? null;
  const aiOnly = Boolean(opts?.aiOnly);
  const excludeAddress = opts?.excludeAddress ?? null;

  const matches: TerminalInfo[] = [];
  for (const term of Object.values(terminals)) {
    if (!term || term.state !== "live") continue;
    if (excludeAddress && term.address === excludeAddress) continue;
    if (term.labels?.["jjdr.role"] === "standalone_shell") continue;
    const labeledProj = term.labels?.["jjdr.project"];
    if (projectId && labeledProj && labeledProj !== projectId) continue;

    const labelWt = term.labels?.["jjdr.worktree"]
      ? normalizePath(term.labels["jjdr.worktree"])
      : "";
    const cwdWt = term.cwd ? normalizePath(term.cwd) : "";
    if (labelWt !== targetNorm && cwdWt !== targetNorm) continue;
    if (aiOnly && isPlainShellTerminal(term)) continue;
    matches.push(term);
  }

  if (matches.length === 0) return null;
  if (preferredAddress) {
    const exact = matches.find((t) => t.address === preferredAddress);
    if (exact) return exact;
  }

  const byCreatedAsc = (a: TerminalInfo, b: TerminalInfo) => {
    const diff = (a.created_ms || 0) - (b.created_ms || 0);
    return diff !== 0 ? diff : a.address.localeCompare(b.address);
  };

  const liveAi = matches
    .filter((t) => !isPlainShellTerminal(t))
    .sort(byCreatedAsc);
  if (liveAi.length > 0) return liveAi[0];

  matches.sort(byCreatedAsc);
  return matches[0] ?? null;
}

export interface ResolveWorktreeLaunchOptions {
  worktreePath: string;
  projectDefaultAgent?: string | null;
  lastAgentByWorktree?: Record<string, string[]>;
  customAgent?: string | null;
  fallback?: string;
}

function resolveRecordedWorktreeAgent(
  worktreePath: string,
  lastAgentByWorktree?: Record<string, string[]>
): string[] {
  if (!lastAgentByWorktree) return [];
  const normWt = normalizePath(worktreePath);
  if (!normWt) return [];
  const saved = sanitizeAgentArgvTokens(lastAgentByWorktree[normWt]);
  if (saved.length === 0 || isPlainShellToken(saved[0])) return [];
  return saved;
}

/**
 * Resolves the argv to launch for a worktree, strictly preferring:
 * 1) explicit `customAgent`
 * 2) worktree's last recorded non-shell AI (`lastAgentByWorktree`)
 * 3) `projectDefaultAgent`
 * 4) `fallback` ("agy")
 */
export function resolveWorktreeLaunchArgv(
  opts: ResolveWorktreeLaunchOptions
): string[] {
  const customTokens = (opts.customAgent ?? "").trim().split(/\s+/).filter(Boolean);
  if (customTokens.length > 0) return customTokens;

  const recorded = resolveRecordedWorktreeAgent(
    opts.worktreePath,
    opts.lastAgentByWorktree
  );
  if (recorded.length > 0) return recorded;

  const projectTokens = (opts.projectDefaultAgent ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (projectTokens.length > 0) return projectTokens;

  const fallbackTokens = (opts.fallback ?? "agy")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return fallbackTokens.length > 0 ? fallbackTokens : ["agy"];
}

/**
 * Returns the user-facing agent label matching `resolveWorktreeLaunchArgv`.
 */
export function resolveWorktreeLaunchLabel(
  opts: Omit<ResolveWorktreeLaunchOptions, "customAgent">
): string {
  const recorded = resolveRecordedWorktreeAgent(
    opts.worktreePath,
    opts.lastAgentByWorktree
  );
  if (recorded.length > 0) {
    return normalizeAgentBin(recorded[0]) || recorded[0];
  }
  const projectDefault = (opts.projectDefaultAgent ?? "").trim();
  if (projectDefault) return projectDefault;
  return (opts.fallback ?? "agy").trim() || "agy";
}

export type AttachedDetachOutcome =
  | { action: "keep" }
  | { action: "keep_finished" }
  | { action: "close_drawer" }
  | { action: "switch"; address: string }
  | { action: "detach" };

export interface ResolveAttachedDetachInput {
  batch: StateBatchPayload;
  curAttached: string | null;
  prevTerminal?: TerminalInfo | null;
  terminals: Record<string, TerminalInfo>;
  allSessions: EnrichedSession[];
  removingWorktreePaths: Record<string, true>;
  viewMode?: ViewMode;
  docTerminalSplitMode?: boolean;
}

/**
 * Determines whether the currently attached terminal should stay attached,
 * switch to a live sibling tab, close the drawer (worktree teardown), or detach.
 * Only explicit removal or lifecycle `state === "finished"` may trigger detach,
 * preventing transient non-lifecycle status words from ejecting live tabs.
 */
export function resolveAttachedDetachOutcome(
  input: ResolveAttachedDetachInput
): AttachedDetachOutcome {
  const {
    batch,
    curAttached,
    prevTerminal,
    terminals,
    allSessions,
    removingWorktreePaths,
  } = input;
  if (!curAttached) return { action: "keep" };

  const wasRemoved = batch.removed_addresses.includes(curAttached);
  const updated = batch.terminals.find((t) => t.address === curAttached);
  const isExplicitlyFinished = Boolean(updated && updated.state === "finished");
  const missingAfterConnectedFullSync = Boolean(
    batch.full_sync && batch.health.connected && !(curAttached in terminals)
  );
  if (!wasRemoved && !isExplicitlyFinished && !missingAfterConnectedFullSync) {
    return { action: "keep" };
  }

  const currentSession =
    allSessions.find((s) => s.address === curAttached) ?? null;
  const rawTerm = updated ?? prevTerminal ?? terminals[curAttached] ?? null;
  const worktreePath =
    currentSession?.worktreePath ||
    rawTerm?.labels?.["jjdr.worktree"] ||
    rawTerm?.cwd ||
    "";
  const normWt = worktreePath ? normalizePath(worktreePath) : "";
  const projectId =
    currentSession?.projectId ?? rawTerm?.labels?.["jjdr.project"] ?? null;

  if (normWt && removingWorktreePaths[normWt]) {
    return { action: "close_drawer" };
  }

  const computedSiblings = getWorktreeLiveSessions(allSessions, currentSession).filter(
    (s) => s.address !== curAttached && terminals[s.address]?.state === "live"
  );
  if (computedSiblings.length > 0) {
    return { action: "switch", address: computedSiblings[0].address };
  }

  if (normWt) {
    const rawSibling = findLiveTerminalForWorktree(terminals, normWt, {
      projectId,
      excludeAddress: curAttached,
    });
    if (rawSibling) {
      return { action: "switch", address: rawSibling.address };
    }
  }

  if (
    isExplicitlyFinished &&
    !wasRemoved &&
    !missingAfterConnectedFullSync &&
    input.viewMode === "radar" &&
    !input.docTerminalSplitMode
  ) {
    return { action: "keep_finished" };
  }

  return { action: "detach" };
}
