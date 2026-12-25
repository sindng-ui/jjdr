export type LiveActivityStage =
  | "reading"
  | "editing"
  | "running"
  | "searching"
  | "web"
  | "agent"
  | "thinking";

export interface LiveActivityStageMeta {
  label: string;
  colorVar: string;
  bgVar: string;
}

export const LIVE_ACTIVITY_STAGE_META: Record<
  LiveActivityStage,
  LiveActivityStageMeta
> = {
  reading: {
    label: "READ",
    colorVar: "var(--accent)",
    bgVar: "var(--accent-soft)",
  },
  editing: {
    label: "EDIT",
    colorVar: "var(--ready-fg)",
    bgVar: "var(--ready-soft)",
  },
  running: {
    label: "RUN",
    colorVar: "var(--run-fg)",
    bgVar: "var(--run-soft)",
  },
  searching: {
    label: "SEARCH",
    colorVar: "var(--warn-fg)",
    bgVar: "var(--warn-soft)",
  },
  web: {
    label: "WEB",
    colorVar: "var(--warn-fg)",
    bgVar: "var(--warn-soft)",
  },
  agent: {
    label: "AGENT",
    colorVar: "var(--accent)",
    bgVar: "var(--accent-soft)",
  },
  thinking: {
    label: "THINK",
    colorVar: "var(--text-secondary)",
    bgVar: "var(--pill-bg)",
  },
};

export interface LiveActivityDetail {
  digest: string | null;
  stage: LiveActivityStage | null;
}

export interface LiveDigestHoldEntry {
  digest: string;
  stage: LiveActivityStage | null;
  turn: number;
  updatedMs: number;
}

export const LIVE_DIGEST_HOLD_MS = 6_000;
export const MAX_DIGEST_HOLD_ENTRIES = 200;

const GENERIC_STATUS_MSGS = new Set([
  "working",
  "working...",
  "running",
  "running...",
  "idle",
  "ready",
  "done",
  "thinking",
  "thinking...",
]);

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P_^X][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]+[@-~]|\x1b.|\u009b[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_AND_ZERO_WIDTH_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u2028\u2029\u2060\ufeff\u2800]/g;

const HAS_WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const SINGLE_WORD_CHAR_RE = /^[\p{L}\p{N}]$/u;

const TUI_CHROME_RE = new RegExp(
  [
    "^(?:\\?\\s+for\\s+|ctrl\\+|esc\\b|shift\\+|tab\\b|enter\\b|alt\\+|press\\s+enter|auto\\s*·\\s*|plan\\s*·\\s*|accept-edits\\s*·\\s*)",
    "\\?\\s*for\\s+(?:shortcuts|help)",
    "shift\\+tab\\s+to\\s+cycle",
    "esc\\s+to\\s+(?:interrupt|cancel|dismiss)",
    "ctrl\\+[a-z]\\s+to\\s+(?:expand|exit|search|edit|cancel|toggle)",
    "press\\s+enter\\s+to\\s+send",
    "bypass\\s+permissions\\s+on",
    "(?:auto-)?accept\\s+edits\\s+on",
    "plan\\s+mode\\s+on",
    "%\\s*context\\s+left",
    "context\\s+left\\s+until\\s+auto-compact",
    "until\\s+auto-compact",
    "claude\\s+code\\s+v\\d",
    "antigravity\\s+cli\\s+\\d",
    "\\(google\\s+ai\\s+pro\\)",
    "^[❯›>]\\s*(?:try\\s+\"|ask\\s+codex\\s+anything|type\\s+your\\s+message)",
    "^(?:[⎿└╰]\\s*)?(?:\\(\\s*no\\s+(?:content|output|matches|results)\\s*\\)|\\(\\s*empty\\s*\\)|(?:\\.\\.\\.|…)\\s*\\+\\d+\\s+lines?.*)$",
  ].join("|"),
  "i"
);

const LEADING_SPINNER_RE = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏●◐◓◑◒•▸▹►▶›❯⎿✳✶✻✽✢\s]+/;
const WRAP_BOX_BORDER_RE = /^[│┃║\s]+|[│┃║\s]+$/g;
const WRAP_RULE_BOOKEND_RE =
  /^(?:[-=_~─━═╌╍┄┅┈┉–—―−⎯]{2,}\s+)(.+?)(?:\s+[-=_~─━═╌╍┄┅┈┉–—―−⎯]{2,})$/;

const TOOL_ACTION_LINE_RE =
  /^(?:Read|Edit|MultiEdit|Write|Update|Bash|Shell|Grep|Glob|WebFetch|WebSearch|Agent|Task|NotebookEdit|TodoWrite|ListDir|FindFiles|RunCommand|Search)\s*\(/i;
const SUB_OUTPUT_DIFF_OR_COUNT_RE =
  /^(?:\d+\s*(?:[│|→]|[-+]\s)|@@\s+-\d+|(?:Read|Wrote|Updated|Edited|Matched|Found|Listed|Deleted|Created)\s+\d+\s+(?:lines?|files?|matches?|results?|bytes?)\b)/i;

const STAGE_READING_RE =
  /^(?:Read|View|Cat|Open)\s*\(|^(?:Reading|Inspecting|Viewing)\b/i;
const STAGE_EDITING_RE =
  /^(?:Edit|MultiEdit|Write|Update|NotebookEdit|ApplyPatch)\s*\(|^(?:Editing|Writing|Updating|Patching|Refactoring|Creating)\b/i;
const STAGE_RUNNING_RE =
  /^(?:Bash|Shell|Command|Run|RunCommand|Terminal)\s*\(|^(?:Running|Compiling|Building|Testing|Executing|Installing|Bundling)\b|^\$\s+|^(?:npm|pnpm|yarn|cargo|vitest|pytest|git|tsc|rustc|go\s+test)\b/i;
const STAGE_SEARCHING_RE =
  /^(?:Grep|Glob|Search|Find|FindFiles|ListDir|Ripgrep)\s*\(|^(?:Searching|Scanning|Finding|Indexing|Grepping)\b/i;
const STAGE_WEB_RE = /^(?:WebFetch|WebSearch|Fetch)\s*\(|^(?:Fetching|Browsing)\b/i;
const STAGE_AGENT_RE = /^(?:Agent|Task|Subagent|Explore)\s*\(/i;
const STAGE_THINKING_RE =
  /^(?:Thinking|Reasoning|Planning|Analyzing|Pondering|Reviewing)\b/i;

const TOOL_CALL_UNWRAP_RE = /^([A-Za-z][A-Za-z0-9_]*)\s*\((.+)\)$/;
const TOOL_CALL_CLAMPED_UNWRAP_RE = /^([A-Za-z][A-Za-z0-9_]*)\s*\((.+…)$/;

const TOOL_NAME_TO_STAGE: Record<string, LiveActivityStage> = {
  read: "reading",
  view: "reading",
  cat: "reading",
  open: "reading",
  edit: "editing",
  multiedit: "editing",
  write: "editing",
  update: "editing",
  notebookedit: "editing",
  applypatch: "editing",
  bash: "running",
  shell: "running",
  command: "running",
  run: "running",
  runcommand: "running",
  terminal: "running",
  grep: "searching",
  glob: "searching",
  search: "searching",
  find: "searching",
  findfiles: "searching",
  listdir: "searching",
  ripgrep: "searching",
  webfetch: "web",
  websearch: "web",
  fetch: "web",
  agent: "agent",
  task: "agent",
  subagent: "agent",
  explore: "agent",
};

const MAX_DIGEST_LEN = 84;
const TOOL_PRIORITY_WINDOW = 6;

function clampDigest(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (cleaned.length <= MAX_DIGEST_LEN) return cleaned;
  return `${cleaned.slice(0, MAX_DIGEST_LEN - 1).trimEnd()}…`;
}

/**
 * Fast-path ANSI escape & invisible control-character stripper.
 * Avoids running escape regex when no ESC / C1 CSI byte is present.
 */
export function stripAnsiFast(raw: string): string {
  let out = raw;
  if (out.includes("\x1b") || out.includes("\u009b")) {
    out = out.replace(ANSI_ESCAPE_RE, "");
  }
  return out.replace(CONTROL_AND_ZERO_WIDTH_RE, "");
}

function isRuleOrBoxCode(code: number): boolean {
  if (
    code === 0x2d || // -
    code === 0x3d || // =
    code === 0x5f || // _
    code === 0x7e || // ~
    code === 0x7c || // |
    code === 0x2b || // +
    code === 0x2a // *
  ) {
    return true;
  }
  if (code >= 0x2500 && code <= 0x259f) return true; // Box Drawing + Block Elements
  if (code >= 0x2010 && code <= 0x2015) return true; // Unicode dashes & horizontal bar
  return (
    code === 0x2017 ||
    code === 0x203e ||
    code === 0x2212 ||
    code === 0x23af ||
    code === 0xfe31 ||
    code === 0xfe32 ||
    code === 0xfe58 ||
    code === 0xfe63 ||
    code === 0xff0d ||
    code === 0xff3f
  );
}

function isBlockArtCode(code: number): boolean {
  return (
    (code >= 0x2580 && code <= 0x2593) ||
    code === 0x25a0 ||
    code === 0x25a1
  );
}

function isWhitespaceCode(code: number): boolean {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0xa0 ||
    (code >= 0x2000 && code <= 0x200f) ||
    code === 0x2800 ||
    code === 0x3000
  );
}

function isAsciiWordCode(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  );
}

function isDecorativeOrRuleCleaned(cleaned: string): boolean {
  if (!cleaned) return true;
  if (!HAS_WORD_CHAR_RE.test(cleaned)) return true;

  let nonSpace = 0;
  let ruleChars = 0;
  let curRuleRun = 0;
  let maxRuleRun = 0;
  let blockChars = 0;
  let wordChars = 0;

  for (const ch of cleaned) {
    const code = ch.codePointAt(0) ?? 0;
    if (isWhitespaceCode(code)) {
      curRuleRun = 0;
      continue;
    }
    nonSpace += 1;
    if (isBlockArtCode(code)) {
      blockChars += 1;
    }
    if (isRuleOrBoxCode(code)) {
      ruleChars += 1;
      curRuleRun += 1;
      if (curRuleRun > maxRuleRun) {
        maxRuleRun = curRuleRun;
      }
    } else {
      curRuleRun = 0;
      if (isAsciiWordCode(code) || (code >= 0x80 && SINGLE_WORD_CHAR_RE.test(ch))) {
        wordChars += 1;
      }
    }
  }

  return (
    blockChars >= 3 ||
    (maxRuleRun >= 5 && (wordChars < 3 || ruleChars * 100 >= nonSpace * 55))
  );
}

function isNoiseCleaned(cleaned: string): boolean {
  if (!cleaned) return true;
  if (isDecorativeOrRuleCleaned(cleaned)) return true;
  return TUI_CHROME_RE.test(cleaned);
}

/**
 * Detects pure horizontal dividers, box-drawing borders, block-art logos,
 * and rule-dominated separator lines (e.g. `----------`, `──────────`, `╌╌╌╌╌`, `──── 12% ──`).
 */
export function isDecorativeOrRuleLine(raw: string): boolean {
  return isDecorativeOrRuleCleaned(stripAnsiFast(raw).trim());
}

/**
 * True when a line is decorative chrome, a divider, a bare prompt, a CLI hotkey footer,
 * or an empty/collapsed tool-result marker.
 */
export function isNoiseActivityLine(raw: string): boolean {
  return isNoiseCleaned(stripAnsiFast(raw).trim());
}

function sanitizeCleanedLine(
  cleaned: string,
  opts?: { stripLeadingSpinner?: boolean; minLength?: number }
): string | null {
  const normalized = cleaned.replace(/\s+/g, " ").trim();
  if (!normalized || isNoiseCleaned(normalized)) return null;

  let text = normalized.replace(WRAP_BOX_BORDER_RE, "").trim();
  const bookendMatch = WRAP_RULE_BOOKEND_RE.exec(text);
  if (bookendMatch) {
    text = bookendMatch[1].trim();
  }
  if (opts?.stripLeadingSpinner !== false) {
    text = text.replace(LEADING_SPINNER_RE, "").trim();
  }

  const minLen = opts?.minLength ?? 3;
  if (!text || text.length < minLen) return null;
  if (text !== normalized && isNoiseCleaned(text)) return null;
  return text;
}

export function sanitizeActivityLine(
  raw: string,
  opts?: { stripLeadingSpinner?: boolean; minLength?: number }
): string | null {
  return sanitizeCleanedLine(stripAnsiFast(raw), opts);
}

export function detectLiveActivityStage(
  digest: string | null
): LiveActivityStage | null {
  if (!digest) return null;
  const trimmed = digest.trim();
  if (!trimmed) return null;
  if (STAGE_READING_RE.test(trimmed)) return "reading";
  if (STAGE_EDITING_RE.test(trimmed)) return "editing";
  if (STAGE_RUNNING_RE.test(trimmed)) return "running";
  if (STAGE_SEARCHING_RE.test(trimmed)) return "searching";
  if (STAGE_WEB_RE.test(trimmed)) return "web";
  if (STAGE_AGENT_RE.test(trimmed)) return "agent";
  if (STAGE_THINKING_RE.test(trimmed)) return "thinking";
  return null;
}

/**
 * Strips redundant `ToolName(...)` wrapper when rendered beside a matching stage badge
 * (e.g. `READ` + `Read(src/App.tsx)` -> `src/App.tsx`).
 */
export function formatLiveDigestForStage(
  digest: string,
  stage: LiveActivityStage | null
): string {
  if (!stage) return digest;
  const match =
    TOOL_CALL_UNWRAP_RE.exec(digest) ?? TOOL_CALL_CLAMPED_UNWRAP_RE.exec(digest);
  if (!match) return digest;
  const toolStage = TOOL_NAME_TO_STAGE[match[1].toLowerCase()];
  if (toolStage !== stage) return digest;
  const inner = match[2].trim();
  return inner.length > 0 ? inner : digest;
}

export function pickCleanPreviewTail(
  previewLines: readonly string[],
  maxLines = 3
): string[] {
  if (maxLines <= 0 || previewLines.length === 0) return [];
  const out: string[] = [];
  for (let i = previewLines.length - 1; i >= 0 && out.length < maxLines; i -= 1) {
    const raw = previewLines[i];
    if (!raw) continue;
    const cleaned = stripAnsiFast(raw).trim();
    if (!cleaned || isNoiseCleaned(cleaned)) continue;
    out.push(cleaned);
  }
  out.reverse();
  return out;
}

function isSubOutputLine(rawTrimmed: string, sanitized: string): boolean {
  if (rawTrimmed.startsWith("⎿")) return true;
  return SUB_OUTPUT_DIFF_OR_COUNT_RE.test(sanitized);
}

/**
 * Pure Worker-safe helper that extracts a single meaningful live activity digest
 * plus its classified tool/activity stage from `statusMsg` or `previewLines`,
 * filtering horizontal dividers, TUI chrome, and empty tool outputs while
 * prioritizing recent tool invocations over terse sub-output/diff lines.
 */
export function extractLiveActivityDetail(
  previewLines: readonly string[],
  statusMsg?: string | null
): LiveActivityDetail {
  if (statusMsg) {
    const sanitizedStatus = sanitizeActivityLine(statusMsg, {
      stripLeadingSpinner: false,
      minLength: 1,
    });
    if (
      sanitizedStatus &&
      !GENERIC_STATUS_MSGS.has(sanitizedStatus.toLowerCase())
    ) {
      const digest = clampDigest(sanitizedStatus);
      return { digest, stage: detectLiveActivityStage(digest) };
    }
  }

  const tail = previewLines.slice(-15);
  let latestMeaningful: string | null = null;
  let latestIsSubOutput = false;
  let recentToolAction: string | null = null;
  let validCount = 0;

  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const rawLine = tail[i];
    if (!rawLine) continue;
    const rawTrimmed = stripAnsiFast(rawLine).trim();
    if (!rawTrimmed) continue;
    const sanitized = sanitizeCleanedLine(rawTrimmed);
    if (!sanitized) continue;

    validCount += 1;
    const isTool = TOOL_ACTION_LINE_RE.test(sanitized);
    if (latestMeaningful === null) {
      latestMeaningful = sanitized;
      latestIsSubOutput = !isTool && isSubOutputLine(rawTrimmed, sanitized);
      if (isTool) {
        recentToolAction = sanitized;
        break;
      }
      if (!latestIsSubOutput) {
        break;
      }
    } else if (isTool) {
      recentToolAction = sanitized;
      break;
    }

    if (validCount >= TOOL_PRIORITY_WINDOW) {
      break;
    }
  }

  if (!latestMeaningful) {
    return { digest: null, stage: null };
  }

  const chosen =
    latestIsSubOutput && recentToolAction ? recentToolAction : latestMeaningful;
  const digest = clampDigest(chosen);
  return { digest, stage: detectLiveActivityStage(digest) };
}

/**
 * Pure Worker-safe helper that extracts a single meaningful live activity line
 * from `statusMsg` or the tail of `previewLines`, filtering AI TUI chrome,
 * dividers, and hotkey footers.
 */
export function extractLiveActivityDigest(
  previewLines: readonly string[],
  statusMsg?: string | null
): string | null {
  return extractLiveActivityDetail(previewLines, statusMsg).digest;
}

/**
 * Bounded same-turn anti-flicker hold for `liveDigest`:
 * keeps the last valid `(digest, stage)` for up to `LIVE_DIGEST_HOLD_MS` (6s)
 * while a live session remains `running` in the same `turn` and temporarily
 * clears/compacts its screen into noise-only output.
 */
export function resolveHeldLiveDigest(
  holdMap: Map<string, LiveDigestHoldEntry>,
  addr: string,
  next: LiveActivityDetail,
  ctx: { isLive: boolean; bucket: string; turn: number; nowMs: number }
): LiveActivityDetail {
  if (next.digest !== null) {
    if (holdMap.has(addr)) {
      holdMap.delete(addr);
    } else if (holdMap.size >= MAX_DIGEST_HOLD_ENTRIES) {
      const oldestKey = holdMap.keys().next().value;
      if (oldestKey !== undefined) {
        holdMap.delete(oldestKey);
      }
    }
    holdMap.set(addr, {
      digest: next.digest,
      stage: next.stage,
      turn: ctx.turn,
      updatedMs: ctx.nowMs,
    });
    return next;
  }

  const prev = holdMap.get(addr);
  if (
    prev &&
    ctx.isLive &&
    ctx.bucket === "running" &&
    prev.turn === ctx.turn &&
    ctx.nowMs >= prev.updatedMs &&
    ctx.nowMs - prev.updatedMs <= LIVE_DIGEST_HOLD_MS
  ) {
    return { digest: prev.digest, stage: prev.stage };
  }

  holdMap.delete(addr);
  return { digest: null, stage: null };
}
