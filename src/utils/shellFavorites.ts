import type { ShellFavoritePath } from "../types/domain";

export const MAX_SHELL_FAVORITES = 50;

/**
 * Normalizes a folder path into a canonical comparison key for deduplication.
 * Preserves drive roots (e.g. `c:/`) while stripping trailing slashes elsewhere.
 */
export function normalizeFavoritePathKey(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, "/");
  if (!trimmed) return "";
  if (/^[a-zA-Z]:\/?$/.test(trimmed)) {
    return `${trimmed[0].toLowerCase()}:/`;
  }
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "").toLowerCase();
}

/**
 * Derives a concise default display label from a filesystem path.
 */
export function deriveDefaultFavoriteLabel(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, "/");
  if (!trimmed) return "Shell";
  if (/^[a-zA-Z]:\/?$/.test(trimmed)) {
    return `${trimmed[0].toUpperCase()}:\\`;
  }
  const clean = trimmed.replace(/\/+$/, "");
  const segments = clean.split("/").filter(Boolean);
  return segments[segments.length - 1] || clean || "Shell";
}

function makeFavoriteId(pathKey: string, idx: number): string {
  let hash = 2166136261;
  for (let i = 0; i < pathKey.length; i++) {
    hash ^= pathKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `shfav-${(hash >>> 0).toString(36)}-${idx}`;
}

/**
 * Normalizes persisted shell favorite paths, removing blanks/duplicates and enforcing the 50-item cap.
 */
export function normalizeShellFavorites(
  list?: ReadonlyArray<Partial<ShellFavoritePath> | null> | null
): ShellFavoritePath[] {
  if (!Array.isArray(list)) return [];
  const seenKeys = new Set<string>();
  const out: ShellFavoritePath[] = [];

  for (const item of list) {
    if (!item || typeof item.path !== "string") continue;
    const trimmedPath = item.path.trim();
    const key = normalizeFavoritePathKey(trimmedPath);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);

    const rawLabel = typeof item.label === "string" ? item.label.trim() : "";
    const label = rawLabel || deriveDefaultFavoriteLabel(trimmedPath);
    const rawId = typeof item.id === "string" ? item.id.trim() : "";
    const id = rawId || makeFavoriteId(key, out.length);

    out.push({ id, label, path: trimmedPath });
    if (out.length >= MAX_SHELL_FAVORITES) break;
  }

  return out;
}

export function isSameFavoritePath(a: string, b: string): boolean {
  const ka = normalizeFavoritePathKey(a);
  const kb = normalizeFavoritePathKey(b);
  return Boolean(ka) && ka === kb;
}

export function addShellFavorite(
  list: ReadonlyArray<ShellFavoritePath>,
  input: { label?: string; path: string }
): {
  next: ShellFavoritePath[];
  added: ShellFavoritePath | null;
  duplicate: boolean;
} {
  const trimmedPath = input.path.trim();
  const key = normalizeFavoritePathKey(trimmedPath);
  if (!key) {
    return { next: [...list], added: null, duplicate: false };
  }
  if (list.some((item) => normalizeFavoritePathKey(item.path) === key)) {
    return { next: [...list], added: null, duplicate: true };
  }

  const label = input.label?.trim() || deriveDefaultFavoriteLabel(trimmedPath);
  const id = `shfav-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;
  const entry: ShellFavoritePath = { id, label, path: trimmedPath };
  const next = [...list, entry].slice(0, MAX_SHELL_FAVORITES);
  return { next, added: entry, duplicate: false };
}

export function updateShellFavorite(
  list: ReadonlyArray<ShellFavoritePath>,
  id: string,
  patch: { label?: string; path: string }
): {
  next: ShellFavoritePath[];
  duplicate: boolean;
} {
  const trimmedPath = patch.path.trim();
  const key = normalizeFavoritePathKey(trimmedPath);
  if (!key) {
    return { next: [...list], duplicate: false };
  }
  const hasDuplicate = list.some(
    (item) => item.id !== id && normalizeFavoritePathKey(item.path) === key
  );
  if (hasDuplicate) {
    return { next: [...list], duplicate: true };
  }

  const label = patch.label?.trim() || deriveDefaultFavoriteLabel(trimmedPath);
  const next = list.map((item) =>
    item.id === id ? { ...item, label, path: trimmedPath } : item
  );
  return { next, duplicate: false };
}

export function removeShellFavorite(
  list: ReadonlyArray<ShellFavoritePath>,
  id: string
): ShellFavoritePath[] {
  return list.filter((item) => item.id !== id);
}
