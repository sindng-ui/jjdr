export type XtermDataClassification =
  | "user"
  | "drop_duplicate_focus"
  | "automatic_reply";

const FOCUS_REPORT_RE = /^(?:\x1b\[[IO])+$/;
const CPR_REPLY_RE = /^\x1b\[\??\d+;\d+R$/;
const DSR_OK_RE = /^\x1b\[0n$/;
const DA_REPLY_RE = /^\x1b\[[?>=][\d;]*c$/;
const DECRQM_REPLY_RE = /^\x1b\[\??[\d;]*\$y$/;
const OSC_COLOR_REPLY_RE = /^\x1b\]1[012];rgb:[0-9a-fA-F/]+(?:\x07|\x1b\\)$/;
const XTWINOPS_SIZE_REPLY_RE = /^\x1b\[[468];\d+;\d+t$/;
const DECRQSS_REPLY_RE = /^\x1bP[01]\$r[\x20-\x7e]*\x1b\\$/;

/**
 * Classifies `term.onData` payloads so xterm.js automatic terminal query replies
 * and duplicate `?1004h` focus reports (`\x1b[I`/`\x1b[O`, already sent via
 * `Frame::focus`) never impersonate human keystrokes (`Frame::data`) or reset
 * `herdr-core`'s 3-second `HC_QUIET_MS` timer.
 */
export function classifyXtermOnData(data: string): XtermDataClassification {
  if (!data || data.charCodeAt(0) !== 0x1b) {
    return "user";
  }
  if (FOCUS_REPORT_RE.test(data)) {
    return "drop_duplicate_focus";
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
