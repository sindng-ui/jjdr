export interface TextRange {
  start: number;
  end: number;
}

/**
 * Pure substring match finder returning non-overlapping `[start, end)` ranges.
 * Works identically in Node/Vitest and browser DOM environments.
 */
export function findMatchRangesInText(
  text: string,
  query: string,
  caseSensitive: boolean
): TextRange[] {
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];
  const haystack = caseSensitive ? text : text.toLowerCase();
  const ranges: TextRange[] = [];
  let fromIndex = 0;
  while (fromIndex <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, fromIndex);
    if (idx === -1) break;
    ranges.push({ start: idx, end: idx + needle.length });
    fromIndex = idx + needle.length;
  }
  return ranges;
}

const FIND_MARK_CLASS = "md-find-mark";
const FIND_ACTIVE_CLASS = "md-find-mark-active";
const SKIP_SELECTOR =
  "svg, script, style, button, .md-mermaid-toolbar, .md-code-header, .md-mermaid-error-box";

/**
 * Unwraps all `<mark class="md-find-mark">` highlights inside `container`
 * and merges adjacent text nodes back together cleanly.
 */
export function clearFindHighlights(container: HTMLElement | null): void {
  if (!container) return;
  const marks = container.querySelectorAll<HTMLElement>(`mark.${FIND_MARK_CLASS}`);
  const touchedParents = new Set<Node>();
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    const text = document.createTextNode(mark.textContent ?? "");
    parent.replaceChild(text, mark);
    touchedParents.add(parent);
  });
  touchedParents.forEach((parent) => {
    parent.normalize();
  });
}

/**
 * Highlights all occurrences of `query` in visible DOM text nodes inside `container`
 * without disturbing SVG diagrams, buttons, or code block headers.
 */
export function applyFindHighlights(
  container: HTMLElement | null,
  query: string,
  caseSensitive: boolean
): HTMLElement[] {
  if (!container) return [];
  clearFindHighlights(container);
  const trimmed = query;
  if (!trimmed) return [];

  const walker = document.createTreeWalker(
    container,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if ((node as Element).matches(SKIP_SELECTOR)) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_SKIP;
        }
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    }
  );

  const textNodes: Text[] = [];
  let cur: Node | null = walker.nextNode();
  while (cur) {
    textNodes.push(cur as Text);
    cur = walker.nextNode();
  }

  const createdMarks: HTMLElement[] = [];
  const MAX_MARKS = 2000;

  for (const node of textNodes) {
    if (createdMarks.length >= MAX_MARKS) break;
    const raw = node.nodeValue ?? "";
    const ranges = findMatchRangesInText(raw, trimmed, caseSensitive);
    if (ranges.length === 0) continue;

    const frag = document.createDocumentFragment();
    let cursor = 0;
    for (const r of ranges) {
      if (createdMarks.length >= MAX_MARKS) break;
      if (r.start > cursor) {
        frag.appendChild(document.createTextNode(raw.slice(cursor, r.start)));
      }
      const mark = document.createElement("mark");
      mark.className = FIND_MARK_CLASS;
      mark.textContent = raw.slice(r.start, r.end);
      frag.appendChild(mark);
      createdMarks.push(mark);
      cursor = r.end;
    }
    if (cursor < raw.length) {
      frag.appendChild(document.createTextNode(raw.slice(cursor)));
    }
    node.parentNode?.replaceChild(frag, node);
  }

  return createdMarks;
}

/**
 * Marks the currently active search result and scrolls it smoothly to center.
 */
export function setActiveFindMark(
  marks: HTMLElement[],
  activeIndex: number,
  scrollIntoView = true
): void {
  const root = marks[0]?.ownerDocument;
  if (root) {
    const prev = root.querySelector(`.${FIND_ACTIVE_CLASS}`);
    if (prev && prev !== marks[activeIndex]) {
      prev.classList.remove(FIND_ACTIVE_CLASS);
    }
  }
  const target = marks[activeIndex];
  if (target) {
    target.classList.add(FIND_ACTIVE_CLASS);
    if (scrollIntoView) {
      target.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }
}
