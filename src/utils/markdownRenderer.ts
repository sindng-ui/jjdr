import DOMPurify from "dompurify";
import { escapeHtml } from "./htmlEscape";
import {
  compileMarkdownRaw,
  isDangerousMarkdownScheme,
  isRemoteOrDataImage,
  type MarkdownHeading,
  type RawMarkdownCompileResult,
} from "./markdownCompileCore";

export { escapeHtml } from "./htmlEscape";
export { isMarkdownFile } from "./fileTypes";
export type { MarkdownHeading, RawMarkdownCompileResult };

export interface MarkdownRenderResult {
  html: string;
  mermaidBlocks: string[];
  headings: MarkdownHeading[];
}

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
    if (!rawSrc || isDangerousMarkdownScheme(rawSrc) || isRemoteOrDataImage(rawSrc)) {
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
    if (href && isDangerousMarkdownScheme(href)) {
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
 * Runs main-thread `DOMPurify` sanitization and safe link/image post-processing
 * on a raw Markdown compile result (from either sync main-thread or Web Worker).
 */
export function finalizeRenderedMarkdown(
  raw: RawMarkdownCompileResult
): MarkdownRenderResult {
  const sanitized = sanitizeHtml(raw.rawHtml);
  const html = postProcessHtml(sanitized);
  return {
    html,
    mermaidBlocks: raw.mermaidBlocks,
    headings: raw.headings,
  };
}

/**
 * Renders GitHub Flavored Markdown (with safe GitHub HTML tags, nested task lists,
 * alerts, syntax-highlighted code blocks, heading TOC metadata, and separated Mermaid blocks).
 */
export function renderMarkdownDocument(markdown: string): MarkdownRenderResult {
  return finalizeRenderedMarkdown(compileMarkdownRaw(markdown));
}

/**
 * Convenience helper returning only the sanitized HTML string.
 */
export function renderMarkdownToHtml(markdown: string): string {
  return renderMarkdownDocument(markdown).html;
}
