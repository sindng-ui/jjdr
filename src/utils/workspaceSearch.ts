export interface WorkspaceHighlightSegment {
  text: string;
  matched: boolean;
}

export interface WorkspaceSearchHighlightOptions {
  useRegex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
}

const MAX_HIGHLIGHT_SEGMENTS = 24;

export function joinFsPath(root: string, rel: string): string {
  const cleanRoot = root.replace(/[\\/]+$/, "");
  const cleanRel = rel.replace(/^[/\\]+/, "");
  const sep = cleanRoot.includes("\\") ? "\\" : "/";
  return `${cleanRoot}${sep}${cleanRel.replace(/\//g, sep)}`;
}

function escapeRegexLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function compileWorkspaceHighlightRegex(
  query: string,
  opts: WorkspaceSearchHighlightOptions
): RegExp | null {
  const trimmed = query.trim();
  if (!trimmed) return null;

  const base = opts.useRegex ? trimmed : escapeRegexLiteral(trimmed);
  const pattern = opts.wholeWord ? `\\b(?:${base})\\b` : base;
  const flags = opts.caseSensitive ? "g" : "gi";
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

/**
 * Splits a preview line using a pre-compiled RegExp (compiled once at list level).
 */
export function splitHighlightSegmentsWithRegex(
  lineText: string,
  re: RegExp | null
): WorkspaceHighlightSegment[] {
  if (!lineText) return [{ text: "", matched: false }];
  if (!re) return [{ text: lineText, matched: false }];

  re.lastIndex = 0;
  const segments: WorkspaceHighlightSegment[] = [];
  let lastIndex = 0;
  let count = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(lineText)) !== null && count < MAX_HIGHLIGHT_SEGMENTS) {
    const start = match.index;
    const text = match[0];
    if (text.length === 0) {
      re.lastIndex = start + 1;
      continue;
    }
    if (start > lastIndex) {
      segments.push({ text: lineText.slice(lastIndex, start), matched: false });
    }
    segments.push({ text, matched: true });
    lastIndex = start + text.length;
    count++;
  }

  if (lastIndex < lineText.length) {
    segments.push({ text: lineText.slice(lastIndex), matched: false });
  }
  return segments.length > 0 ? segments : [{ text: lineText, matched: false }];
}

/**
 * Split a preview line into matched/unmatched segments for inline highlighting.
 * Bounded segment cap guarantees zero UI freeze even on adversarial patterns.
 */
export function splitHighlightSegments(
  lineText: string,
  query: string,
  opts: WorkspaceSearchHighlightOptions
): WorkspaceHighlightSegment[] {
  return splitHighlightSegmentsWithRegex(
    lineText,
    compileWorkspaceHighlightRegex(query, opts)
  );
}
