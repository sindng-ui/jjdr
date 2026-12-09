export interface CodeFindOptions {
  useRegex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
}

export function buildCodeFindRegex(
  query: string,
  opts: CodeFindOptions
): { regex: RegExp | null; error: string | null } {
  const q = query.trim();
  if (!q) return { regex: null, error: null };
  try {
    const body = opts.useRegex
      ? opts.wholeWord
        ? `\\b(?:${q})\\b`
        : q
      : opts.wholeWord
      ? `\\b${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`
      : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const flags = opts.caseSensitive ? "g" : "gi";
    return { regex: new RegExp(body, flags), error: null };
  } catch (err) {
    return { regex: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Safely post-highlights text segments inside syntax-highlighted HTML (never mutating HTML tags)
 * for visible virtualized rows only (~40 lines -> 0-jank).
 */
export function applyViewportHtmlHighlight(
  highlightedHtml: string,
  findRegex: RegExp | null,
  selectedWord: string | null
): string {
  if (!findRegex && !selectedWord) return highlightedHtml;

  const wordRe =
    selectedWord && /^[A-Za-z_][A-Za-z0-9_]{1,64}$/.test(selectedWord)
      ? new RegExp(`\\b${selectedWord}\\b`, "g")
      : null;

  // Split into HTML tags vs text nodes
  const parts = highlightedHtml.split(/(<[^>]+>)/g);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part || part.startsWith("<")) continue;
    let out = part;
    if (findRegex) {
      findRegex.lastIndex = 0;
      out = out.replace(findRegex, (m) =>
        m ? `<mark class="jjdr-code-find-mark">${m}</mark>` : m
      );
    } else if (wordRe) {
      wordRe.lastIndex = 0;
      out = out.replace(wordRe, (m) => `<span class="jjdr-code-word-occ">${m}</span>`);
    }
    parts[i] = out;
  }
  return parts.join("");
}
