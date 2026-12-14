import { listDirtyWorktreeFiles } from "../services/tauriSymbolSearchBridge";
import { normalizePath } from "../workers/dashboardLogic";

const DIRTY_FILES_TTL_MS = 12_000;
const MAX_DIRTY_CACHE_ENTRIES = 64;

interface CachedDirtyEntry {
  fetchedAtMs: number;
  files: string[];
}

const dirtyCache = new Map<string, CachedDirtyEntry>();
const inFlight = new Map<string, Promise<string[]>>();

/**
 * Returns dirty Git files for a worktree with a 12s TTL in-memory cache and
 * in-flight deduplication so switching between `DocTerminalLeftPane` and `QuickFileModal`
 * does not spawn redundant `git status` subprocesses.
 */
export async function getDirtyWorktreeFilesCached(
  worktreePath: string,
  forceRefresh = false
): Promise<string[]> {
  const key = normalizePath(worktreePath);
  if (!key) return [];
  const now = Date.now();
  if (!forceRefresh) {
    const cached = dirtyCache.get(key);
    if (cached && now - cached.fetchedAtMs < DIRTY_FILES_TTL_MS) {
      return cached.files;
    }
  }
  const existing = inFlight.get(key);
  if (existing) return existing;

  const req = listDirtyWorktreeFiles(worktreePath)
    .then((files) => {
      if (dirtyCache.size >= MAX_DIRTY_CACHE_ENTRIES && !dirtyCache.has(key)) {
        const oldest = dirtyCache.keys().next().value;
        if (oldest !== undefined) dirtyCache.delete(oldest);
      }
      dirtyCache.set(key, { fetchedAtMs: Date.now(), files });
      return files;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, req);
  return req;
}

export function invalidateDirtyFilesCache(worktreePath?: string): void {
  if (!worktreePath) {
    dirtyCache.clear();
    return;
  }
  dirtyCache.delete(normalizePath(worktreePath));
}
