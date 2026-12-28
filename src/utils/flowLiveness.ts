import { isPlainShellTerminal, normalizePath } from "../workers/dashboardLogic";
import type { TerminalInfo } from "../types/domain";

export function terminalBelongsToWorktree(
  term: TerminalInfo,
  normWt: string
): boolean {
  if (!normWt) return false;
  const labelWt = term.labels?.["jjdr.worktree"]
    ? normalizePath(term.labels["jjdr.worktree"])
    : "";
  if (labelWt === normWt) return true;
  const cwdWt = term.cwd ? normalizePath(term.cwd) : "";
  return cwdWt === normWt;
}

const worktreeAiLivenessIndexCache = new WeakMap<
  Record<string, TerminalInfo>,
  Map<string, 1 | 2>
>();

function getWorktreeAiLivenessIndex(
  terminals: Record<string, TerminalInfo>
): Map<string, 1 | 2> {
  const cached = worktreeAiLivenessIndexCache.get(terminals);
  if (cached) return cached;
  const index = new Map<string, 1 | 2>();
  for (const addr in terminals) {
    const term = terminals[addr];
    if (!term || term.state !== "live" || isPlainShellTerminal(term)) continue;
    const st = (term.status?.state ?? "").toLowerCase();
    const level: 1 | 2 = st === "working" || st === "running" ? 2 : 1;
    const labelWt = term.labels?.["jjdr.worktree"];
    if (labelWt) {
      const normLabelWt = normalizePath(labelWt);
      if (normLabelWt && (index.get(normLabelWt) ?? 0) < level) {
        index.set(normLabelWt, level);
      }
    }
    const cwdWt = term.cwd ? normalizePath(term.cwd) : "";
    if (cwdWt && (index.get(cwdWt) ?? 0) < level) {
      index.set(cwdWt, level);
    }
  }
  worktreeAiLivenessIndexCache.set(terminals, index);
  return index;
}

/**
 * Single zero-allocation primitive liveness bitmask for a specific Flow worktree:
 * 0 = no live AI session, 1 = live idle/waiting AI session, 2 = live running AI session.
 * Uses a WeakMap index keyed on `terminals` so 30ms applyBatch ticks resolve in O(1).
 */
export function selectWorktreeAiLivenessMask(
  terminals: Record<string, TerminalInfo>,
  attachedAddress: string | null,
  normWt: string
): 0 | 1 | 2 {
  if (!normWt) return 0;
  const attached = attachedAddress ? terminals[attachedAddress] : undefined;
  if (
    attached &&
    attached.state === "live" &&
    !isPlainShellTerminal(attached) &&
    terminalBelongsToWorktree(attached, normWt)
  ) {
    const st = (attached.status?.state ?? "").toLowerCase();
    if (st === "working" || st === "running") return 2;
  }
  return getWorktreeAiLivenessIndex(terminals).get(normWt) ?? 0;
}
