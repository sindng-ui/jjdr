import { escapeHtml } from "./htmlEscape";

const MAX_HIGHLIGHT_LINE_LENGTH = 4000;

function nextNonWsChar(line: string, start: number): string {
  let k = start;
  while (k < line.length) {
    const c = line[k];
    if (c !== " " && c !== "\t") return c;
    k++;
  }
  return "";
}

function escapeHtmlChar(ch: string): string {
  switch (ch) {
    case "&":
      return "&amp;";
    case "<":
      return "&lt;";
    case ">":
      return "&gt;";
    case '"':
      return "&quot;";
    case "'":
      return "&#39;";
    default:
      return ch;
  }
}

export type CodeLanguage =
  | "cpp"
  | "csharp"
  | "rust"
  | "typescript"
  | "python"
  | "go"
  | "java"
  | "json"
  | "toml"
  | "yaml"
  | "css"
  | "html"
  | "shell"
  | "sql"
  | "diff"
  | "plain";

const EXT_LANG_MAP: Record<string, CodeLanguage> = {
  c: "cpp",
  h: "cpp",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  inl: "cpp",
  cs: "csharp",
  java: "java",
  kt: "java",
  rs: "rust",
  ts: "typescript",
  tsx: "typescript",
  js: "typescript",
  jsx: "typescript",
  mjs: "typescript",
  cjs: "typescript",
  py: "python",
  pyi: "python",
  go: "go",
  json: "json",
  jsonc: "json",
  toml: "toml",
  yaml: "yaml",
  yml: "yaml",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ps1: "shell",
  psm1: "shell",
  bat: "shell",
  cmd: "shell",
  sql: "sql",
  diff: "diff",
  patch: "diff",
};

const LANG_LABELS: Record<CodeLanguage, string> = {
  cpp: "C / C++",
  csharp: "C#",
  rust: "Rust",
  typescript: "TS / JS",
  python: "Python",
  go: "Go",
  java: "Java / Kotlin",
  json: "JSON",
  toml: "TOML",
  yaml: "YAML",
  css: "CSS",
  html: "HTML / XML",
  shell: "Shell",
  sql: "SQL",
  diff: "Diff",
  plain: "Text",
};

export function detectCodeLanguage(path: string): CodeLanguage {
  const lower = path.toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  if (base === "dockerfile" || base === "makefile" || base === "cmakelists.txt") {
    return "shell";
  }
  const dot = base.lastIndexOf(".");
  if (dot === -1) return "plain";
  const ext = base.slice(dot + 1);
  return EXT_LANG_MAP[ext] ?? "plain";
}

export function getLanguageLabel(lang: CodeLanguage): string {
  return LANG_LABELS[lang];
}

const KEYWORDS_BY_LANG: Partial<Record<CodeLanguage, Set<string>>> = {
  cpp: new Set([
    "alignas", "alignof", "auto", "bool", "break", "case", "catch", "char", "class",
    "const", "constexpr", "consteval", "continue", "default", "delete", "do", "double",
    "else", "enum", "explicit", "export", "extern", "false", "float", "for", "friend",
    "goto", "if", "inline", "int", "long", "mutable", "namespace", "new", "noexcept",
    "nullptr", "operator", "override", "private", "protected", "public", "return",
    "short", "signed", "sizeof", "static", "static_cast", "dynamic_cast", "reinterpret_cast",
    "struct", "switch", "template", "this", "throw", "true", "try", "typedef", "typename",
    "union", "unsigned", "using", "virtual", "void", "volatile", "while", "final",
    "size_t", "uint8_t", "uint16_t", "uint32_t", "uint64_t", "int32_t", "int64_t", "std",
  ]),
  csharp: new Set([
    "abstract", "as", "async", "await", "base", "bool", "break", "byte", "case", "catch",
    "char", "checked", "class", "const", "continue", "decimal", "default", "delegate", "do",
    "double", "else", "enum", "event", "explicit", "extern", "false", "finally", "fixed",
    "float", "for", "foreach", "get", "goto", "if", "implicit", "in", "init", "int",
    "interface", "internal", "is", "lock", "long", "namespace", "new", "nint", "nuint",
    "null", "object", "operator", "out", "override", "params", "partial", "private",
    "protected", "public", "readonly", "record", "ref", "required", "return", "sbyte",
    "scoped", "sealed", "set", "short", "sizeof", "stackalloc", "static", "string",
    "struct", "switch", "this", "throw", "true", "try", "typeof", "uint", "ulong",
    "unchecked", "unsafe", "ushort", "using", "var", "virtual", "void", "volatile",
    "where", "while", "with", "yield", "Task", "List", "Dictionary", "IEnumerable",
  ]),
  rust: new Set([
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum",
    "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod",
    "move", "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super",
    "trait", "true", "type", "unsafe", "use", "where", "while", "Option", "Result",
    "Some", "None", "Ok", "Err", "String", "Vec", "Arc", "Box", "bool", "usize", "isize",
    "u8", "u16", "u32", "u64", "i32", "i64", "f32", "f64",
  ]),
  typescript: new Set([
    "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
    "debugger", "default", "delete", "do", "else", "enum", "export", "extends", "false",
    "finally", "for", "from", "function", "if", "implements", "import", "in", "instanceof",
    "interface", "let", "new", "null", "of", "package", "private", "protected", "public",
    "readonly", "return", "static", "super", "switch", "this", "throw", "true", "try",
    "type", "typeof", "undefined", "var", "void", "while", "yield", "string", "number",
    "boolean", "unknown", "never", "any", "Record", "Promise",
  ]),
  python: new Set([
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del",
    "elif", "else", "except", "False", "finally", "for", "from", "global", "if", "import",
    "in", "is", "lambda", "None", "nonlocal", "not", "or", "pass", "raise", "return",
    "True", "try", "while", "with", "yield", "self", "int", "str", "float", "bool", "dict", "list",
  ]),
  go: new Set([
    "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough",
    "for", "func", "go", "goto", "if", "import", "interface", "map", "package", "range",
    "return", "select", "struct", "switch", "type", "var", "true", "false", "nil", "error",
    "string", "int", "int64", "uint64", "bool", "byte", "rune", "any",
  ]),
  java: new Set([
    "abstract", "async", "await", "boolean", "bool", "break", "byte", "case", "catch",
    "char", "class", "const", "continue", "default", "do", "double", "else", "enum",
    "extends", "false", "final", "finally", "float", "for", "foreach", "if", "implements",
    "import", "in", "int", "interface", "internal", "long", "namespace", "new", "null",
    "override", "package", "private", "protected", "public", "readonly", "record", "return",
    "sealed", "short", "static", "string", "struct", "super", "switch", "this", "throw",
    "throws", "true", "try", "using", "var", "virtual", "void", "while",
  ]),
  shell: new Set([
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "until",
    "case", "esac", "function", "return", "exit", "export", "local", "echo", "set",
    "param", "foreach", "switch", "try", "catch", "finally", "true", "false", "null",
  ]),
  sql: new Set([
    "select", "from", "where", "join", "left", "right", "inner", "outer", "on", "as",
    "and", "or", "not", "in", "is", "null", "order", "by", "group", "having", "limit",
    "insert", "into", "values", "update", "set", "delete", "create", "table", "index",
    "drop", "alter", "distinct", "union", "all", "case", "when", "then", "else", "end",
  ]),
};

function isIdentStartCode(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentCharCode(c: number): boolean {
  return isIdentStartCode(c) || (c >= 48 && c <= 57);
}

function isNumPartCode(c: number): boolean {
  return (
    (c >= 48 && c <= 57) ||
    (c >= 65 && c <= 70) ||
    (c >= 97 && c <= 102) ||
    c === 120 || c === 88 || // x X
    c === 111 || c === 79 || // o O
    c === 98 || c === 66 ||  // b B
    c === 46 || c === 95     // . _
  );
}

function isPascalTypeWord(word: string): boolean {
  if (word.length <= 1) return false;
  const first = word.charCodeAt(0);
  if (first < 65 || first > 90) return false;
  for (let k = 1; k < word.length; k++) {
    const c = word.charCodeAt(k);
    if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95)) {
      return false;
    }
  }
  return true;
}

function wrapToken(cls: string, raw: string): string {
  return `<span class="${cls}">${escapeHtml(raw)}</span>`;
}

/**
 * Ultra-fast single-line syntax highlighter (zero external parser overhead).
 * Designed to run inside a virtualized row list so only visible ~45 lines are tokenized.
 */
export function highlightCodeLine(line: string, lang: CodeLanguage): string {
  if (!line) return " ";
  if (line.length > MAX_HIGHLIGHT_LINE_LENGTH) {
    return escapeHtml(line);
  }

  if (lang === "diff") {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      return wrapToken("cv-diff-add", line);
    }
    if (line.startsWith("-") && !line.startsWith("---")) {
      return wrapToken("cv-diff-del", line);
    }
    if (line.startsWith("@@")) {
      return wrapToken("cv-diff-hunk", line);
    }
    return escapeHtml(line);
  }

  if (lang === "plain") {
    return escapeHtml(line);
  }

  if ((lang === "cpp" || lang === "csharp") && /^\s*#\s*\w+/.test(line)) {
    return wrapToken("cv-preproc", line);
  }

  if (lang === "toml") {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("#")) return wrapToken("cv-comment", line);
    if (trimmed.startsWith("[")) return wrapToken("cv-type", line);
  }

  if (lang === "html") {
    return highlightHtmlLine(line);
  }

  const hashComment =
    lang === "python" || lang === "shell" || lang === "toml" || lang === "yaml";
  const slashComment =
    lang === "cpp" ||
    lang === "csharp" ||
    lang === "rust" ||
    lang === "typescript" ||
    lang === "go" ||
    lang === "java" ||
    lang === "css" ||
    lang === "json";
  const dashComment = lang === "sql";

  const keywords = KEYWORDS_BY_LANG[lang];
  const caseInsensitiveKw = lang === "sql";

  let out = "";
  let i = 0;
  const n = line.length;

  while (i < n) {
    const ch = line[i];

    // Line comments
    if (hashComment && ch === "#") {
      out += wrapToken("cv-comment", line.slice(i));
      break;
    }
    if (slashComment && ch === "/" && line[i + 1] === "/") {
      out += wrapToken("cv-comment", line.slice(i));
      break;
    }
    if (dashComment && ch === "-" && line[i + 1] === "-") {
      out += wrapToken("cv-comment", line.slice(i));
      break;
    }
    // Inline block comment /* ... */
    if (slashComment && ch === "/" && line[i + 1] === "*") {
      const end = line.indexOf("*/", i + 2);
      const sliceEnd = end === -1 ? n : end + 2;
      out += wrapToken("cv-comment", line.slice(i, sliceEnd));
      i = sliceEnd;
      continue;
    }

    // String literals ("...", '...', `...`)
    if (ch === '"' || ch === "'" || (lang === "typescript" && ch === "`")) {
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (line[j] === "\\" && j + 1 < n) {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      const rawStr = line.slice(i, j);
      // JSON property key detection ("key":)
      if (lang === "json" && nextNonWsChar(line, j) === ":") {
        out += wrapToken("cv-prop", rawStr);
      } else {
        out += wrapToken("cv-string", rawStr);
      }
      i = j;
      continue;
    }

    // Numbers (charCodeAt fast path, zero regex in hot loop)
    const chCode = ch.charCodeAt(0);
    if (
      chCode >= 48 &&
      chCode <= 57 &&
      (i === 0 || !isIdentCharCode(line.charCodeAt(i - 1)))
    ) {
      let j = i + 1;
      while (j < n && isNumPartCode(line.charCodeAt(j))) j++;
      out += wrapToken("cv-number", line.slice(i, j));
      i = j;
      continue;
    }

    // Identifiers / Keywords / Types / YAML-TOML keys
    if (isIdentStartCode(chCode)) {
      let j = i + 1;
      while (j < n) {
        const c = line.charCodeAt(j);
        if (isIdentCharCode(c)) {
          j++;
        } else if (c === 45 && (lang === "css" || lang === "yaml" || lang === "toml")) {
          j++;
        } else {
          break;
        }
      }
      const word = line.slice(i, j);
      const lookup = caseInsensitiveKw ? word.toLowerCase() : word;

      const nextCh =
        lang === "yaml" || lang === "toml" ? nextNonWsChar(line, j) : "";
      if (nextCh === ":" || nextCh === "=") {
        out += wrapToken("cv-prop", word);
      } else if (lang === "json" && (word === "true" || word === "false" || word === "null")) {
        out += wrapToken("cv-keyword", word);
      } else if (keywords?.has(lookup)) {
        out += wrapToken("cv-keyword", word);
      } else if (isPascalTypeWord(word)) {
        out += wrapToken("cv-type", word);
      } else if (line[j] === "(") {
        out += wrapToken("cv-fn", word);
      } else {
        out += escapeHtml(word);
      }
      i = j;
      continue;
    }

    out += escapeHtmlChar(ch);
    i += 1;
  }

  return out;
}

function highlightHtmlLine(line: string): string {
  // Simple tag / attribute / string highlight for HTML & XML
  const escaped = escapeHtml(line);
  return escaped.replace(
    /(&lt;!--[\s\S]*?--&gt;)|(&lt;\/?[A-Za-z0-9:_-]+)|(\/?&gt;)|(&quot;[^&]*?&quot;)/g,
    (m, comment, tag, close, str) => {
      if (comment) return `<span class="cv-comment">${comment}</span>`;
      if (tag) return `<span class="cv-keyword">${tag}</span>`;
      if (close) return `<span class="cv-keyword">${close}</span>`;
      if (str) return `<span class="cv-string">${str}</span>`;
      return m;
    }
  );
}
