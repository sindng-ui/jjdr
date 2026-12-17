import type { MarkdownViewerTarget } from "../store/useUiStore";

export const MAX_MD_NAV_HISTORY = 40;

export type MarkdownLinkAction =
  | { kind: "noop" }
  | { kind: "blocked"; reason: string }
  | { kind: "anchor"; headingId: string }
  | { kind: "external"; url: string }
  | {
      kind: "local_file";
      candidatePaths: string[];
      isMarkdown: boolean;
      headingId?: string;
      initialLine?: number;
    };

export interface MarkdownNavEntry {
  target: MarkdownViewerTarget;
  scrollTop: number;
}

const MARKDOWN_EXT_RE = /\.(md|mdx|markdown)$/i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const URI_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const DANGEROUS_SCHEME_RE = /^(javascript|vbscript|data):/i;
const EXTERNAL_SCHEME_RE = /^(https?|mailto):/i;

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function preferBackslash(referencePath: string): boolean {
  return referencePath.includes("\\") && !referencePath.startsWith("/");
}

function toPosixSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

function formatWithSep(posixPath: string, useBackslash: boolean): string {
  return useBackslash ? posixPath.replace(/\//g, "\\") : posixPath;
}

export function isMarkdownPath(filePath: string): boolean {
  return MARKDOWN_EXT_RE.test(filePath);
}

/**
 * Parse `#L12`, `#L12-L30`, `#L12C4`, or `#12` line fragments for code viewer links.
 */
export function parseLineFragment(fragment?: string): number | undefined {
  if (!fragment) return undefined;
  const trimmed = fragment.trim();
  const match = /^L?(\d+)(?:[-:,C]\w*)?$/i.exec(trimmed);
  if (!match) return undefined;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Normalize a POSIX-style path (supports optional Windows drive prefix like `C:/...`).
 * Resolves `.` and `..` segments cleanly without climbing past root.
 */
function normalizePosixPath(rawPosix: string): string {
  const driveMatch = /^([a-zA-Z]:)(\/.*)?$/.exec(rawPosix);
  const drivePrefix = driveMatch ? driveMatch[1] : "";
  const rest = driveMatch ? driveMatch[2] ?? "/" : rawPosix;
  const isAbs = rest.startsWith("/");
  const segments = rest.split("/");
  const stack: string[] = [];

  for (const seg of segments) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!isAbs && !drivePrefix) {
        stack.push("..");
      }
      continue;
    }
    stack.push(seg);
  }

  if (drivePrefix) {
    return `${drivePrefix}/${stack.join("/")}`;
  }
  return isAbs ? `/${stack.join("/")}` : stack.join("/");
}

/**
 * Return the parent directory of a file path, preserving separator style.
 */
export function getParentDir(filePath: string): string {
  const useBackslash = preferBackslash(filePath);
  const posix = toPosixSlashes(filePath).replace(/\/+$/, "");
  const idx = posix.lastIndexOf("/");
  if (idx < 0) return "";
  if (idx === 0) return "/";
  const parent = posix.slice(0, idx);
  if (/^[a-zA-Z]:$/.test(parent)) {
    return formatWithSep(`${parent}/`, useBackslash);
  }
  return formatWithSep(parent, useBackslash);
}

/**
 * Resolve `relativePart` against `baseDir`, preserving `baseDir`'s separator style.
 */
export function resolveRelativeFsPath(baseDir: string, relativePart: string): string {
  const useBackslash = preferBackslash(baseDir);
  const basePosix = toPosixSlashes(baseDir).replace(/\/+$/, "");
  const relPosix = toPosixSlashes(relativePart).replace(/^\/+/, "");
  const combined = basePosix ? `${basePosix}/${relPosix}` : relPosix;
  const normalized = normalizePosixPath(combined);
  return formatWithSep(normalized, useBackslash);
}

/**
 * Compute a displayable relative path from `rootPath` (using `/` separators).
 * Falls back to filename when `absPath` is outside `rootPath`.
 */
export function computeRelativeDisplayPath(absPath: string, rootPath: string): string {
  const normAbs = normalizePosixPath(toPosixSlashes(absPath));
  const normRoot = normalizePosixPath(toPosixSlashes(rootPath)).replace(/\/+$/, "");

  if (normRoot) {
    const absLower = normAbs.toLowerCase();
    const rootLower = normRoot.toLowerCase();
    if (absLower === rootLower) {
      return "";
    }
    if (absLower.startsWith(`${rootLower}/`)) {
      return normAbs.slice(normRoot.length + 1);
    }
  }

  const slashIdx = normAbs.lastIndexOf("/");
  return slashIdx >= 0 ? normAbs.slice(slashIdx + 1) : normAbs;
}

function parseFileUrlToFsPath(rawUrl: string, useBackslash: boolean): string | null {
  // Strip `file://` prefix (supports `file:///C:/foo`, `file://localhost/C:/foo`, `file:///home/foo`)
  let rest = rawUrl.replace(/^file:\/\//i, "");
  if (rest.toLowerCase().startsWith("localhost/")) {
    rest = rest.slice("localhost".length);
  }
  const decoded = safeDecode(rest);
  // Windows file URI like `/C:/Users/...`
  if (/^\/[a-zA-Z]:[\\/]/.test(decoded)) {
    const normalized = normalizePosixPath(toPosixSlashes(decoded.slice(1)));
    return formatWithSep(normalized, useBackslash);
  }
  if (WINDOWS_DRIVE_RE.test(decoded)) {
    const normalized = normalizePosixPath(toPosixSlashes(decoded));
    return formatWithSep(normalized, useBackslash);
  }
  if (decoded.startsWith("/")) {
    const normalized = normalizePosixPath(toPosixSlashes(decoded));
    return formatWithSep(normalized, useBackslash);
  }
  return null;
}

/**
 * Classify an `<a href="...">` inside MarkdownViewerModal into a safe, non-navigating action.
 * Never allows raw WebView2 top-level navigation.
 */
export function classifyMarkdownHref(
  rawHref: string,
  currentAbsolutePath: string,
  rootPath: string
): MarkdownLinkAction {
  const trimmed = rawHref.trim();
  if (!trimmed) {
    return { kind: "noop" };
  }

  if (DANGEROUS_SCHEME_RE.test(trimmed)) {
    return { kind: "blocked", reason: "허용되지 않는 링크 스킴입니다." };
  }

  if (trimmed.startsWith("#")) {
    return { kind: "anchor", headingId: trimmed.slice(1) };
  }

  if (EXTERNAL_SCHEME_RE.test(trimmed)) {
    return { kind: "external", url: trimmed };
  }

  const useBackslash = preferBackslash(currentAbsolutePath) || preferBackslash(rootPath);

  // Split optional `#fragment` and `?query`
  const hashIdx = trimmed.indexOf("#");
  const withoutHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const rawFragment = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : undefined;
  const fragment = rawFragment !== undefined && rawFragment.length > 0 ? rawFragment : undefined;

  const queryIdx = withoutHash.indexOf("?");
  const rawPathPart = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;

  if (!rawPathPart) {
    return fragment ? { kind: "anchor", headingId: fragment } : { kind: "noop" };
  }

  // Handle `file://` URLs
  if (/^file:\/\//i.test(rawPathPart)) {
    const fsPath = parseFileUrlToFsPath(rawPathPart, useBackslash);
    if (!fsPath) {
      return { kind: "blocked", reason: "올바르지 않은 file:// 경로입니다." };
    }
    const md = isMarkdownPath(fsPath);
    return {
      kind: "local_file",
      candidatePaths: [fsPath],
      isMarkdown: md,
      headingId: md ? fragment : undefined,
      initialLine: md ? undefined : parseLineFragment(fragment),
    };
  }

  // Reject other unknown URI schemes (but do NOT confuse Windows drive letter `C:/` with a scheme)
  if (!WINDOWS_DRIVE_RE.test(rawPathPart)) {
    const schemeMatch = URI_SCHEME_RE.exec(rawPathPart);
    if (schemeMatch && schemeMatch[1].length > 1) {
      return {
        kind: "blocked",
        reason: `지원하지 않는 링크 스킴(${schemeMatch[1]}:)입니다.`,
      };
    }
  }

  const decodedPath = safeDecode(rawPathPart);
  const candidates: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (p: string) => {
    const key = p.replace(/\\/g, "/").toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(p);
    }
  };

  if (WINDOWS_DRIVE_RE.test(decodedPath)) {
    addCandidate(formatWithSep(normalizePosixPath(toPosixSlashes(decodedPath)), useBackslash));
  } else if (decodedPath.startsWith("/")) {
    // Leading `/` in repo docs usually means repo-root-relative (e.g. `/docs/guide.md`).
    if (rootPath) {
      const normRoot = normalizePosixPath(toPosixSlashes(rootPath)).replace(/\/+$/, "");
      if (
        normRoot.startsWith("/") &&
        decodedPath.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)
      ) {
        addCandidate(formatWithSep(normalizePosixPath(decodedPath), useBackslash));
      } else {
        addCandidate(resolveRelativeFsPath(rootPath, decodedPath.slice(1)));
      }
    }
    if (!useBackslash) {
      addCandidate(normalizePosixPath(decodedPath));
    }
  } else {
    const currentDir = getParentDir(currentAbsolutePath);
    if (currentDir) {
      addCandidate(resolveRelativeFsPath(currentDir, decodedPath));
    }
    // Fallback to repo root for links written relative to repo root (e.g. `docs/foo.md`)
    if (rootPath && !decodedPath.startsWith("./") && !decodedPath.startsWith("../")) {
      addCandidate(resolveRelativeFsPath(rootPath, decodedPath));
    }
  }

  if (candidates.length === 0) {
    return { kind: "blocked", reason: "링크 경로를 해석할 수 없습니다." };
  }

  const md = isMarkdownPath(candidates[0]);
  return {
    kind: "local_file",
    candidatePaths: candidates,
    isMarkdown: md,
    headingId: md ? fragment : undefined,
    initialLine: md ? undefined : parseLineFragment(fragment),
  };
}

/**
 * Push a new entry onto bounded Back/Forward navigation history.
 * Truncates any forward entries past `currentIndex` and enforces `MAX_MD_NAV_HISTORY`.
 */
export function pushMarkdownNavHistory(
  stack: MarkdownNavEntry[],
  currentIndex: number,
  entry: MarkdownNavEntry
): { stack: MarkdownNavEntry[]; index: number } {
  const base = currentIndex >= 0 ? stack.slice(0, currentIndex + 1) : [];
  const next = [...base, entry];
  if (next.length > MAX_MD_NAV_HISTORY) {
    const overflow = next.length - MAX_MD_NAV_HISTORY;
    next.splice(0, overflow);
  }
  return { stack: next, index: next.length - 1 };
}
