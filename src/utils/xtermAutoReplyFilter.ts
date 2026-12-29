export type XtermDataClassification =
  | "user"
  | "drop_duplicate_focus"
  | "drop_mouse_hover"
  | "automatic_reply";

const FOCUS_REPORT_RE = /^(?:\x1b\[[IO])+$/;
const SGR_MOUSE_MOTION_ALL_RE = /^(?:\x1b\[<\d+;\d+;\d+M)+$/;
const SGR_MOUSE_EVENT_RE = /\x1b\[<(\d+);\d+;\d+M/g;
const CPR_REPLY_RE = /^\x1b\[\??\d+;\d+R$/;
const DSR_OK_RE = /^\x1b\[0n$/;
const DA_REPLY_RE = /^\x1b\[[?>=][\d;]*c$/;
const DECRQM_REPLY_RE = /^\x1b\[\??[\d;]*\$y$/;
const OSC_COLOR_REPLY_RE = /^\x1b\]1[012];rgb:[0-9a-fA-F/]+(?:\x07|\x1b\\)$/;
const XTWINOPS_SIZE_REPLY_RE = /^\x1b\[[468];\d+;\d+t$/;
const DECRQSS_REPLY_RE = /^\x1bP[01]\$r[\x20-\x7e]*\x1b\\$/;

function isUnpressedHoverCode(cb: number): boolean {
  // Bit 5 (32) = motion, bit 6 (64) = wheel (must be 0), low 2 bits == 3 = no button pressed.
  // Covers cb in {35, 39, 43, 47, 51, 55, 59, 63} across Shift/Alt/Ctrl modifier combinations.
  return (cb & 96) === 32 && (cb & 3) === 3;
}

/**
 * Returns true when `data` consists strictly of unpressed `?1003h` (Any-Event) mouse hover
 * motion reports in SGR (`\x1b[<Cb;Cx;CyM`) or X10 (`\x1b[M<cb><x><y>`) format.
 * Clicks (`cb & 3 !== 3`), button releases (`...m`), drags (`32..34`), wheel events (`64..67`),
 * and any mixed keyboard/paste sequences return false.
 */
export function isUnpressedMouseHoverSequence(data: string): boolean {
  if (data.length < 6 || data.charCodeAt(0) !== 0x1b || data.charCodeAt(1) !== 0x5b) {
    return false;
  }
  const third = data.charCodeAt(2);
  if (third === 0x3c /* '<' */) {
    if (!SGR_MOUSE_MOTION_ALL_RE.test(data)) {
      return false;
    }
    SGR_MOUSE_EVENT_RE.lastIndex = 0;
    let matchedAny = false;
    let m: RegExpExecArray | null;
    while ((m = SGR_MOUSE_EVENT_RE.exec(data)) !== null) {
      matchedAny = true;
      const cb = Number(m[1]);
      if (!isUnpressedHoverCode(cb)) {
        return false;
      }
    }
    return matchedAny;
  }
  if (third === 0x4d /* 'M' */ && data.length === 6) {
    const cb = data.charCodeAt(3) - 32;
    return cb >= 0 && isUnpressedHoverCode(cb);
  }
  return false;
}

/**
 * Classifies `term.onData` payloads so xterm.js automatic terminal query replies,
 * duplicate `?1004h` focus reports (`\x1b[I`/`\x1b[O`), and unpressed `?1003h` mouse
 * hover storms never impersonate human keystrokes (`Frame::data`) or reset
 * `herdr-core`'s 3-second `HC_QUIET_MS` timer.
 */
export function classifyXtermOnData(data: string): XtermDataClassification {
  if (!data || data.charCodeAt(0) !== 0x1b) {
    return "user";
  }
  if (FOCUS_REPORT_RE.test(data)) {
    return "drop_duplicate_focus";
  }
  if (isUnpressedMouseHoverSequence(data)) {
    return "drop_mouse_hover";
  }
  if (
    CPR_REPLY_RE.test(data) ||
    DSR_OK_RE.test(data) ||
    DA_REPLY_RE.test(data) ||
    DECRQM_REPLY_RE.test(data) ||
    OSC_COLOR_REPLY_RE.test(data) ||
    XTWINOPS_SIZE_REPLY_RE.test(data) ||
    DECRQSS_REPLY_RE.test(data)
  ) {
    return "automatic_reply";
  }
  return "user";
}
