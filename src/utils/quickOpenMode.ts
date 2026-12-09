export interface ParsedQuickOpenQuery {
  mode: "file" | "symbol" | "outline" | "line";
  text: string;
  line?: number;
  col?: number;
}

export interface RecentFileEntry {
  projectId: string;
  rootPath: string;
  relativePath: string;
  openedAtMs: number;
}

const RECENT_FILES_STORAGE_KEY = "jjdr.recent_files_v1";
export const MAX_RECENT_FILES = 24;

/**
 * Parse VS Code-style Quick Open input prefixes:
 * - `#symbol` -> workspace symbol search
 * - `@symbol` -> in-file outline jump (when CodeViewer is open)
 * - `:120` or `:120:8` -> go to line/col in active CodeViewer
 * - `foo.cs:120` or `foo.cs:120:8` -> file search + initial line/col jump
 */
export function parseQuickOpenQuery(raw: string): ParsedQuickOpenQuery {
  const trimmed = raw.trim();
  if (trimmed.startsWith("#")) {
    return { mode: "symbol", text: trimmed.slice(1).trim() };
  }
  if (trimmed.startsWith("@")) {
    return { mode: "outline", text: trimmed.slice(1).trim() };
  }
  if (trimmed.startsWith(":")) {
    const rest = trimmed.slice(1).trim();
    const parts = rest.split(":");
    const line = parseInt(parts[0] ?? "", 10);
    const col = parts[1] ? parseInt(parts[1], 10) : undefined;
    return {
      mode: "line",
      text: rest,
      line: Number.isFinite(line) && line > 0 ? line : undefined,
      col: col !== undefined && Number.isFinite(col) && col > 0 ? col : undefined,
    };
  }

  // Detect trailing `:line` or `:line:col` suffix on file query (e.g. `App.tsx:42` or `App.tsx:42:10`)
  const suffixMatch = /^(.+?):(\d+)(?::(\d+))?$/.exec(trimmed);
  if (suffixMatch) {
    const line = parseInt(suffixMatch[2], 10);
    const col = suffixMatch[3] ? parseInt(suffixMatch[3], 10) : undefined;
    return {
      mode: "file",
      text: suffixMatch[1].trim(),
      line: Number.isFinite(line) && line > 0 ? line : undefined,
      col: col !== undefined && Number.isFinite(col) && col > 0 ? col : undefined,
    };
  }

  return { mode: "file", text: raw };
}

export function readRecentFiles(): RecentFileEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_FILES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is RecentFileEntry =>
          x &&
          typeof x.projectId === "string" &&
          typeof x.rootPath === "string" &&
          typeof x.relativePath === "string" &&
          typeof x.openedAtMs === "number"
      )
      .slice(0, MAX_RECENT_FILES);
  } catch {
    return [];
  }
}

export function recordRecentFile(entry: Omit<RecentFileEntry, "openedAtMs">): void {
  try {
    const prev = readRecentFiles();
    const normRoot = entry.rootPath.replace(/\\/g, "/").toLowerCase();
    const normRel = entry.relativePath.replace(/\\/g, "/").toLowerCase();
    const next: RecentFileEntry[] = [
      { ...entry, openedAtMs: Date.now() },
      ...prev.filter(
        (item) =>
          !(
            item.projectId === entry.projectId &&
            item.rootPath.replace(/\\/g, "/").toLowerCase() === normRoot &&
            item.relativePath.replace(/\\/g, "/").toLowerCase() === normRel
          )
      ),
    ].slice(0, MAX_RECENT_FILES);
    localStorage.setItem(RECENT_FILES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}
