use crate::herdr::protocol::strip_ansi;

/// Maximum number of normalized content lines hashed for stable screen fingerprinting.
const FINGERPRINT_TAIL_LINES: usize = 10;

/// Strip box-drawing borders (`│`, `┃`, etc.) and whitespace from both ends of a line.
pub fn trim_box_borders(line: &str) -> &str {
    line.trim().trim_matches(|c: char| {
        c.is_whitespace()
            || matches!(
                c,
                '│' | '┃' | '╭' | '╮' | '╰' | '╯' | '┌' | '┐' | '└' | '┘' | '─' | '━' | '═'
            )
    })
}

/// Returns true if the line is purely box-drawing / divider / whitespace characters
/// with no alphanumeric content.
pub fn is_box_or_divider_line(trimmed: &str) -> bool {
    !trimmed.chars().any(|c| c.is_alphanumeric())
}

/// Returns true if a trimmed line is Gemini CLI TUI chrome, footer status bar, empty prompt,
/// or transient spinner/cancel status that should NOT invalidate an acknowledged content lock.
pub fn is_volatile_tui_chrome(trimmed: &str) -> bool {
    let inner = trim_box_borders(trimmed);
    if inner.is_empty() {
        return true;
    }
    if is_box_or_divider_line(inner) {
        return true;
    }
    // Empty interactive prompt cursor inside or outside box borders
    let stripped_prompt = inner
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, '>' | '❯' | '›' | '»' | '$'));
    if stripped_prompt.is_empty() {
        return true;
    }
    // Leading Braille spinner line (volatile animation / background MCP or status)
    if let Some(first) = inner.chars().next() {
        if ('\u{2800}'..='\u{28ff}').contains(&first) {
            return true;
        }
    }

    let low = inner.to_lowercase();
    low.contains("type your message")
        || low.contains("press 'i' for insert")
        || low.contains("press 'esc' for normal mode")
        || low.contains("for shortcuts")
        || low.contains("no sandbox")
        || low.contains("see /docs")
        || low.contains("context left")
        || low.contains("ctrl+c to exit")
        || low.contains("ctrl+c again to exit")
        || low.contains("shift+tab")
        || low.contains("yolo mode")
        || low.contains("bypass permissions")
        || low.contains("esc to cancel")
        || low.contains("ctrl+c to cancel")
        || low.contains("waiting for model")
        || low.contains("connecting to mcp servers")
        || low.starts_with("using:")
        || (low.contains("gemini-") && (low.contains('%') || low.contains("sandbox") || low.contains("model")))
}

/// Compute a fast, deterministic, noise-resistant FNV-1a 64-bit fingerprint over the
/// bottom 10 substantive conversation/output lines of a terminal screen.
///
/// Ignores:
/// - ANSI escape sequences & carriage returns
/// - Box-drawing dividers & borders (including resize reflow width changes)
/// - Gemini CLI footer status bars (context %, model name, sandbox hint, shortcuts, tips)
/// - Volatile numeric counters (timers, clocks, token counts) and repeated whitespace
///
/// Zero heap allocations per line in the hot loop (only hashes the final 10 slices).
pub fn compute_stable_screen_fingerprint(raw_text: &str) -> u64 {
    let cleaned = strip_ansi(raw_text);
    compute_stable_screen_fingerprint_clean(&cleaned)
}

/// Compute a sensitive FNV-1a 64-bit activity hash over the bottom 36 non-empty lines
/// preserving spinner glyphs, elapsed timer digits, and tool-output changes.
/// Used exclusively to detect live screen activity while `working` or confirming `done`,
/// whereas `compute_stable_screen_fingerprint_clean` remains for post-ack stability locking.
pub fn compute_raw_activity_hash(raw_text: &str) -> u64 {
    let cleaned = strip_ansi(raw_text);
    compute_raw_activity_hash_clean(&cleaned)
}

pub fn compute_raw_activity_hash_clean(cleaned: &str) -> u64 {
    const ACTIVITY_TAIL_LINES: usize = 36;
    let mut tail: Vec<&str> = Vec::with_capacity(ACTIVITY_TAIL_LINES);
    for raw_line in cleaned.lines().rev() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        tail.push(trimmed);
        if tail.len() >= ACTIVITY_TAIL_LINES {
            break;
        }
    }
    tail.reverse();

    let mut hash: u64 = 0xcbf29ce484222325;
    for line in &tail {
        for b in line.as_bytes() {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(0x100000001b3);
        }
        hash ^= 0x0a;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Zero-strip variant used when caller has already stripped ANSI escape sequences once.
pub fn compute_stable_screen_fingerprint_clean(cleaned: &str) -> u64 {
    // Scan from the bottom and stop as soon as we collect 10 substantive lines (O(1) on 50k-line floods)
    let mut substantive: Vec<&str> = Vec::with_capacity(FINGERPRINT_TAIL_LINES);
    for raw_line in cleaned.lines().rev() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || is_volatile_tui_chrome(trimmed) {
            continue;
        }
        substantive.push(trim_box_borders(trimmed));
        if substantive.len() >= FINGERPRINT_TAIL_LINES {
            break;
        }
    }
    substantive.reverse();

    let mut hash: u64 = 0xcbf29ce484222325;
    for line in &substantive {
        let mut prev_space = false;
        let mut prev_digit = false;
        for ch in line.chars() {
            if ('\u{2800}'..='\u{28ff}').contains(&ch) {
                continue;
            }
            if ch.is_whitespace() {
                if !prev_space {
                    hash ^= b' ' as u64;
                    hash = hash.wrapping_mul(0x100000001b3);
                    prev_space = true;
                }
                prev_digit = false;
                continue;
            }
            prev_space = false;
            if ch.is_ascii_digit() {
                if !prev_digit {
                    hash ^= b'#' as u64;
                    hash = hash.wrapping_mul(0x100000001b3);
                    prev_digit = true;
                }
                continue;
            }
            prev_digit = false;
            let mut buf = [0u8; 4];
            for b in ch.encode_utf8(&mut buf).as_bytes() {
                hash ^= u64::from(*b);
                hash = hash.wrapping_mul(0x100000001b3);
            }
        }
        hash ^= 0x0a;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_fingerprint_ignores_footer_resize_timers_and_context_percent_drift() {
        let screen_open_pane = "\
✦ Implemented the auth middleware fix cleanly.
All 42 unit tests passed.
╭──────────────────────────────────────────╮
│ >   Type your message or @path/to/file   │
╰──────────────────────────────────────────╯
~/repo (main*)   no sandbox (see /docs)   gemini-2.5-pro (98% context left)
? for shortcuts   12:34:05
";
        let screen_closed_pane_and_drifted = "\
✦ Implemented the auth middleware fix cleanly.
All 45 unit tests passed.
╭────────────────────────────────────────────────────────────────────╮
│ >   Type your message or @path/to/file                             │
╰────────────────────────────────────────────────────────────────────╯
~/repo (main*)   no sandbox (see /docs)   gemini-2.5-pro (97% context left)
Using: 2 GEMINI.md files | 3 MCP servers
Press Ctrl+C again to exit
";
        assert_eq!(
            compute_stable_screen_fingerprint(screen_open_pane),
            compute_stable_screen_fingerprint(screen_closed_pane_and_drifted)
        );
    }

    #[test]
    fn stable_fingerprint_detects_genuine_new_conversation_content() {
        let turn1 = "\
✦ Updated login.ts and verified build.
╭──────────────────────────────────────────╮
│ > Type your message or @path/to/file     │
╰──────────────────────────────────────────╯
~/repo (main) no sandbox gemini-2.5-pro (98% context left)
";
        let turn2 = "\
✦ Updated login.ts and verified build.
> Now refactor the billing module and add tests
✦ Reading src/billing/index.ts...
";
        assert_ne!(
            compute_stable_screen_fingerprint(turn1),
            compute_stable_screen_fingerprint(turn2)
        );
    }

    #[test]
    fn stable_fingerprint_ignores_braille_and_mcp_status_flicker() {
        let idle = "Done! Ready for your next task.\n> Type your message\n";
        let flicker = "Done! Ready for your next task.\n⠋ Connecting to MCP servers... (1/2)\n> Type your message\n";
        assert_eq!(
            compute_stable_screen_fingerprint(idle),
            compute_stable_screen_fingerprint(flicker)
        );
    }
}
