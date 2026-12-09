/** Lightweight match location retained for F4 / Shift+F4 cycling (drops heavy `line_text`). */
export interface LastSearchLocation {
  relative_path: string;
  line: number;
  col: number;
}

export interface LastSearchSnapshot {
  query: string;
  projectId: string;
  projectName: string;
  repoPath: string;
  rootPath: string;
  branch: string;
  matches: LastSearchLocation[];
  cursor: number;
}

const MAX_STORED_MATCHES = 400;
let snapshot: LastSearchSnapshot | null = null;

export function setLastSearchSnapshot(
  next: Omit<LastSearchSnapshot, "cursor" | "matches"> & {
    matches: ReadonlyArray<LastSearchLocation>;
  },
  initialCursor = 0
): void {
  const capped: LastSearchLocation[] = next.matches
    .slice(0, MAX_STORED_MATCHES)
    .map((m) => ({
      relative_path: m.relative_path,
      line: m.line,
      col: m.col,
    }));
  snapshot = {
    ...next,
    matches: capped,
    cursor: Math.min(Math.max(0, initialCursor), Math.max(0, capped.length - 1)),
  };
}

export function getLastSearchSnapshot(): LastSearchSnapshot | null {
  return snapshot;
}

export function clearLastSearchSnapshot(): void {
  snapshot = null;
}

export function stepLastSearchResult(delta: 1 | -1): {
  match: LastSearchLocation;
  index: number;
  total: number;
  snapshot: LastSearchSnapshot;
} | null {
  if (!snapshot || snapshot.matches.length === 0) return null;
  const total = snapshot.matches.length;
  const nextIdx = (snapshot.cursor + delta + total) % total;
  snapshot = { ...snapshot, cursor: nextIdx };
  return {
    match: snapshot.matches[nextIdx],
    index: nextIdx,
    total,
    snapshot,
  };
}
