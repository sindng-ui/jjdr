import DOMPurify from "dompurify";
import { Marked, type Tokens } from "marked";
import { detectCodeLanguage, highlightCodeLine } from "./codeHighlighter";

export interface MarkdownHeading {
  id: string;
  text: string;
  level: number;
}

export interface MarkdownRenderResult {
  html: string;
  mermaidBlocks: string[];
  headings: MarkdownHeading[];
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isDangerousScheme(rawUrl: string): boolean {
  const cleaned = rawUrl.replace(/[\u0000-\u001F\s]+/g, "").toLowerCase();
  return (
    cleaned.startsWith("javascript:") ||
    cleaned.startsWith("vbscript:") ||
    cleaned.startsWith("data:text/html") ||
    cleaned.startsWith("data:application/")
  );
}

function isRemoteOrDataImage(src: string): boolean {
  const lower = src.trim().toLowerCase();
  return (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("data:image/") ||
    lower.startsWith("blob:")
  );
}

function slugifyHeading(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
  return slug || "section";
}

function decodeBasicEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripTagsToPlainText(html: string): string {
  return decodeBasicEntities(html.replace(/<[^>]*>/g, "")).trim();
}

const ALERT_META: Record<string, { label: string; cls: string }> = {
  NOTE: { label: "Note", cls: "md-alert-note" },
  TIP: { label: "Tip", cls: "md-alert-tip" },
  IMPORTANT: { label: "Important", cls: "md-alert-important" },
  WARNING: { label: "Warning", cls: "md-alert-warning" },
  CAUTION: { label: "Caution", cls: "md-alert-caution" },
};

const ALLOWED_TAGS = [
  "a",
  "abbr",
  "b",
  "blockquote",
  "br",
  "code",
  "dd",
  "del",
  "details",
  "div",
  "dl",
  "dt",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "input",
  "ins",
  "kbd",
  "li",
  "mark",
  "ol",
  "p",
  "picture",
  "pre",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "section",
  "small",
  "source",
  "span",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "tt",
  "u",
  "ul",
  "var",
  "button",
];

const ALLOWED_ATTR = [
  "href",
  "title",
  "target",
  "rel",
  "src",
  "alt",
  "width",
  "height",
  "loading",
  "id",
  "class",
  "align",
  "type",
  "disabled",
  "checked",
  "start",
  "open",
  "colspan",
  "rowspan",
  "data-copy-code",
  "data-mermaid-idx",
  "data-local-img-src",
];

function sanitizeNodeFallback(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<\/?(?:iframe|object|embed|form|meta|base|link)\b[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(
      /(href|src)\s*=\s*(["'])\s*(?:javascript|vbscript):[^"']*\2/gi,
      '$1="#"'
    );
}

function sanitizeHtml(rawHtml: string): string {
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    return DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ALLOW_DATA_ATTR: false,
      ADD_ATTR: ["data-copy-code", "data-mermaid-idx", "data-local-img-src"],
    });
  }
  return sanitizeNodeFallback(rawHtml);
}

/**
 * Post-processes sanitized HTML so raw HTML `<img src="./foo.png">` tags get converted to
 * `data-local-img-src` (for safe Rust base64 resolution) and external `<a>` tags get safe rel attrs.
 */
function postProcessHtml(html: string): string {
  let out = html.replace(/<img\b([^>]*)>/gi, (full, attrs: string) => {
    if (/\bdata-local-img-src\s*=/i.test(attrs)) return full;
    const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (!srcMatch) return full;
    const rawSrc = srcMatch[1] ?? srcMatch[2] ?? "";
    if (!rawSrc || isDangerousScheme(rawSrc) || isRemoteOrDataImage(rawSrc)) {
      return full;
    }
    const strippedAttrs = attrs.replace(
      /\bsrc\s*=\s*(?:"[^"]*"|'[^']*')/i,
      'src=""'
    );
    return `<img${strippedAttrs} data-local-img-src="${escapeHtml(rawSrc)}">`;
  });

  out = out.replace(/<a\b([^>]*)>/gi, (full, attrs: string) => {
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const href = hrefMatch ? hrefMatch[1] ?? hrefMatch[2] ?? "" : "";
    if (href && isDangerousScheme(href)) {
      return full.replace(
        /\bhref\s*=\s*(?:"[^"]*"|'[^']*')/i,
        'href="#"'
      );
    }
    if (/^https?:\/\//i.test(href) && !/\btarget\s*=/i.test(attrs)) {
      return `<a${attrs} target="_blank" rel="noopener noreferrer">`;
    }
    return full;
  });

  return out;
}

/**
 * Renders GitHub Flavored Markdown (with safe GitHub HTML tags, nested task lists,
 * alerts, syntax-highlighted code blocks, heading TOC metadata, and separated Mermaid blocks).
 */
export function renderMarkdownDocument(markdown: string): MarkdownRenderResult {
  const mermaidBlocks: string[] = [];
  const headings: MarkdownHeading[] = [];
  const slugCounts = new Map<string, number>();

  const instance = new Marked({
    gfm: true,
    breaks: false,
  });

  instance.use({
    renderer: {
      heading({ tokens, depth }: Tokens.Heading): string {
        const innerHtml = this.parser.parseInline(tokens);
        const plain = stripTagsToPlainText(innerHtml);
        const base = slugifyHeading(plain);
        const seen = slugCounts.get(base) ?? 0;
        slugCounts.set(base, seen + 1);
        const id = seen === 0 ? base : `${base}-${seen}`;
        headings.push({ id, text: plain || id, level: depth });
        return `<h${depth} id="${escapeHtml(id)}">${innerHtml}</h${depth}>\n`;
      },

      code({ text, lang }: Tokens.Code): string {
        const cleanLang = (lang ?? "").trim().split(/\s+/)[0] || "";
        if (cleanLang.toLowerCase() === "mermaid") {
          const idx = mermaidBlocks.length;
          mermaidBlocks.push(text);
          return `<div class="md-mermaid-slot" data-mermaid-idx="${idx}"></div>\n`;
        }
        const hlLang = cleanLang
          ? detectCodeLanguage(`snippet.${cleanLang}`)
          : "plain";
        const highlighted = text
          .replace(/\r\n/g, "\n")
          .split("\n")
          .map((line) => highlightCodeLine(line, hlLang))
          .join("\n");
        const badge = escapeHtml(cleanLang || "text");
        return `<div class="md-code-block"><div class="md-code-header"><span class="md-code-lang">${badge}</span><button type="button" class="md-copy-btn" data-copy-code="true">Copy</button></div><pre><code>${highlighted}</code></pre></div>\n`;
      },

      checkbox({ checked }: Tokens.Checkbox): string {
        return `<input type="checkbox" class="md-task-checkbox" disabled${
          checked ? ' checked=""' : ""
        } />`;
      },

      listitem(item: Tokens.ListItem): string {
        const body = this.parser.parse(item.tokens);
        if (item.task) {
          return `<li class="md-task-item">${body}</li>\n`;
        }
        return `<li>${body}</li>\n`;
      },

      blockquote({ tokens }: Tokens.Blockquote): string {
        const inner = this.parser.parse(tokens);
        const alertMatch = inner.match(
          /^\s*<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s*<\/p>|\s*<br\s*\/?>\s*|\s+)/i
        );
        if (alertMatch) {
          const key = alertMatch[1].toUpperCase();
          const meta = ALERT_META[key] ?? ALERT_META.NOTE;
          const fullPrefix = alertMatch[0];
          const cleaned = fullPrefix.trimEnd().endsWith("</p>")
            ? inner.slice(fullPrefix.length)
            : `<p>${inner.slice(fullPrefix.length)}`;
          return `<div class="md-alert ${meta.cls}"><div class="md-alert-title">${meta.label}</div><div class="md-alert-body">${cleaned}</div></div>\n`;
        }
        return `<blockquote>${inner}</blockquote>\n`;
      },

      table(token: Tokens.Table): string {
        const ths = token.header
          .map((cell) => {
            const align = cell.align ? ` align="${cell.align}"` : "";
            return `<th${align}>${this.parser.parseInline(cell.tokens)}</th>`;
          })
          .join("");
        const trs = token.rows
          .map((row) => {
            const tds = row
              .map((cell) => {
                const align = cell.align ? ` align="${cell.align}"` : "";
                return `<td${align}>${this.parser.parseInline(cell.tokens)}</td>`;
              })
              .join("");
            return `<tr>${tds}</tr>`;
          })
          .join("");
        return `<div class="md-table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>\n`;
      },

      link({ href, title, tokens }: Tokens.Link): string {
        const inner = this.parser.parseInline(tokens);
        if (!href || isDangerousScheme(href)) {
          return inner;
        }
        const safeHref = escapeHtml(href);
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        const targetAttr = /^https?:\/\//i.test(href)
          ? ' target="_blank" rel="noopener noreferrer"'
          : "";
        return `<a href="${safeHref}"${titleAttr}${targetAttr}>${inner}</a>`;
      },

      image({ href, title, text }: Tokens.Image): string {
        if (!href || isDangerousScheme(href)) {
          return escapeHtml(text || "");
        }
        const altAttr = escapeHtml(text || "");
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        if (isRemoteOrDataImage(href)) {
          return `<img src="${escapeHtml(href)}" alt="${altAttr}" loading="lazy"${titleAttr} />`;
        }
        return `<img src="" data-local-img-src="${escapeHtml(
          href
        )}" alt="${altAttr}" loading="lazy"${titleAttr} />`;
      },
    },
  });

  const rawHtml = instance.parse(markdown.replace(/\r\n/g, "\n")) as string;
  const sanitized = sanitizeHtml(rawHtml);
  const html = postProcessHtml(sanitized);

  return { html, mermaidBlocks, headings };
}

/**
 * Convenience helper returning only the sanitized HTML string.
 */
export function renderMarkdownToHtml(markdown: string): string {
  return renderMarkdownDocument(markdown).html;
}

export function isMarkdownFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith(".md") ||
    lower.endsWith(".markdown") ||
    lower.endsWith(".mdx")
  );
}
