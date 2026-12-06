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

const DECORATIVE_LINE_RE = /^[─━═╭╰│┌└┐┘├┤┬┴┼\-=_*~·•\s]+$/;
const BARE_PROMPT_RE = /^[>$#❯➜%]\s*$/;
const HOTKEY_HINT_RE =
  /^(?:\?\s+for\s+|ctrl\+|esc\b|shift\+|tab\b|enter\b|alt\+|press\s+enter)/i;
const LEADING_SPINNER_RE = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏●◐◓◑◒•▸▹►▶›\s]+/;

const MAX_DIGEST_LEN = 84;

function clampDigest(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (cleaned.length <= MAX_DIGEST_LEN) return cleaned;
  return `${cleaned.slice(0, MAX_DIGEST_LEN - 1).trimEnd()}…`;
}

/**
 * Pure Worker-safe helper that extracts a single meaningful live activity line
 * from `statusMsg` or the tail of `previewLines`, filtering AI TUI chrome,
 * dividers, and hotkey footers.
 */
export function extractLiveActivityDigest(
  previewLines: string[],
  statusMsg?: string | null
): string | null {
  const trimmedStatus = statusMsg?.trim() ?? "";
  if (
    trimmedStatus.length > 0 &&
    !GENERIC_STATUS_MSGS.has(trimmedStatus.toLowerCase())
  ) {
    return clampDigest(trimmedStatus);
  }

  const tail = previewLines.slice(-15);
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const raw = tail[i]?.trim() ?? "";
    if (!raw) continue;
    if (DECORATIVE_LINE_RE.test(raw)) continue;
    if (BARE_PROMPT_RE.test(raw)) continue;
    if (HOTKEY_HINT_RE.test(raw)) continue;

    const stripped = raw.replace(LEADING_SPINNER_RE, "").trim();
    if (!stripped || stripped.length < 3) continue;
    if (DECORATIVE_LINE_RE.test(stripped)) continue;
    return clampDigest(stripped);
  }

  return null;
}
