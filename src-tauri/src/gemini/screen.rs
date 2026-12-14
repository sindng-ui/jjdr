use crate::gemini::fingerprint::trim_box_borders;
use crate::herdr::protocol::strip_ansi;
use crate::herdr::types::Status;

/// Detailed result from Layer-2 Gemini CLI screen analysis.
#[derive(Debug, Clone)]
pub struct GeminiScreenAnalysis {
    pub status: Option<(Status, bool)>,
    pub has_active_input: bool,
    pub has_live_cancel_hint: bool,
    pub has_active_working_signal: bool,
    pub has_active_foreground_shell: bool,
    pub has_background_processes: bool,
}

fn is_confirmation_option_line(low: &str) -> bool {
    low.contains("allow once")
        || low.contains("allow for this session")
        || low.contains("allow for all future")
        || low.contains("allow always")
        || low.contains("yes, allow")
        || low.contains("yes, proceed")
        || low.contains("yes, run")
        || low.contains("proceed anyway")
        || low.contains("suggest changes")
        || low.contains("modify with external editor")
        || low.contains("disable loop detection")
        || low.contains("keep loop detection")
        || low.contains("no (esc)")
        || low.contains("no, cancel")
}

/// Strictly matches an active Gemini CLI input bar (including box-bordered variants
/// like `│ > Type your message or @path/to/file │` or `│ > │`), while rejecting
/// confirmation radio cursors (`> Allow once`) and code diff lines (`> const x = 1;`).
fn is_strict_input_bar_line_lower(low_trimmed: &str) -> bool {
    let inner = trim_box_borders(low_trimmed);
    if inner.is_empty() {
        return false;
    }
    if is_confirmation_option_line(inner) {
        return false;
    }
    inner.contains("type your message")
        || inner.contains("press 'i' for insert")
        || inner.contains("press 'esc' for normal mode")
        || inner == ">"
        || inner == "❯"
        || inner == "›"
        || inner == "*"
}

fn is_spinner_char(c: char) -> bool {
    ('\u{2800}'..='\u{28ff}').contains(&c)
        || matches!(
            c,
            '◐' | '◓' | '◑' | '◒' | '◴' | '◷' | '◶' | '◵' | '\u{22B6}' | '\u{22B7}'
        )
}

/// Returns true when a trimmed line begins with Gemini CLI's `toggle` executing-tool spinner
/// (`⊶` / `⊷`, `\u{22B6}` / `\u{22B7}`) followed by non-empty tool text.
fn starts_with_executing_tool_spinner(orig: &str) -> bool {
    let inner = trim_box_borders(orig);
    let mut chars = inner.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !matches!(first, '\u{22B6}' | '\u{22B7}') {
        return false;
    }
    chars.as_str().trim().chars().any(|c| c.is_alphanumeric())
}

/// Returns true when a trimmed line begins with a Unicode Braille, geometric, or executing-tool
/// toggle spinner character followed by non-empty status text (e.g. `⠋ Analyzing...` or `⊶ Shell`).
fn starts_with_braille_spinner(orig: &str) -> bool {
    let inner = trim_box_borders(orig);
    let mut chars = inner.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !is_spinner_char(first) {
        return false;
    }
    chars.as_str().trim().chars().any(|c| c.is_alphanumeric())
}

fn is_mcp_background_line(low: &str) -> bool {
    low.contains("connecting to mcp servers") || low.contains("mcp server")
}

/// Matches Gemini CLI v0.71+ foreground shell / subagent / hook / retry indicators that replace
/// or coexist with `LoadingIndicator` while work is genuinely active in the terminal.
fn is_active_foreground_shell_or_agent_line(orig: &str, low: &str) -> bool {
    if starts_with_executing_tool_spinner(orig) {
        return true;
    }
    let inner_low = trim_box_borders(low);
    if inner_low.len() > 140 {
        return false;
    }
    inner_low.contains("shell awaiting input")
        || inner_low.contains("(tab to focus)")
        || inner_low.contains("(press tab to focus)")
        || inner_low.contains("shift+tab to unfocus")
        || inner_low.contains("to unfocus)")
        || inner_low.contains("executing hook:")
        || inner_low.contains("executing hooks:")
        || inner_low.contains("running subagent ")
        || inner_low.contains("running agent...")
        || (inner_low.contains("running ") && inner_low.contains(" agents..."))
        || inner_low.ends_with("(running...)")
        || inner_low.contains(" (running...)")
        || inner_low.contains("rate limit reached. cooling down")
        || inner_low.contains("this is taking a bit longer, we're still on it")
        || (inner_low.starts_with("trying to reach ") && inner_low.contains("(attempt "))
}

/// Matches Gemini CLI's footer background-process summary (`<N> Background process(es)`)
/// in the bottom 10 lines without false-matching prose that merely mentions "background process".
fn has_background_process_summary(tail_lower: &[String]) -> bool {
    let footer_start = tail_lower.len().saturating_sub(10);
    tail_lower[footer_start..].iter().any(|low| {
        if let Some(idx) = low.find("background process") {
            low[..idx]
                .trim_end()
                .chars()
                .last()
                .is_some_and(|c| c.is_ascii_digit())
        } else {
            false
        }
    })
}

/// Matches Gemini CLI's active cancel/streaming status indicator (e.g. `⠋ Thinking... (esc to cancel, 6s)`
/// or `ctrl+c to cancel`) while avoiding false matches on prose inside long model answers.
fn is_live_cancel_status_line(orig: &str, low: &str) -> bool {
    let has_cancel_phrase = low.contains("esc to cancel")
        || low.contains("ctrl+c to cancel")
        || low.contains("press esc to cancel");
    if !has_cancel_phrase {
        return false;
    }
    // Live TUI status bars are concise or accompanied by a spinner / parenthesized hint
    let has_spinner = starts_with_braille_spinner(orig);
    let has_paren_hint =
        low.contains("(esc to cancel") || low.contains("(ctrl+c to cancel");
    has_spinner || has_paren_hint || low.len() <= 100
}

/// Detailed Layer-2 screen analyzer returning both the inferred status transition
/// and structural screen flags (`has_active_input`, `has_live_cancel_hint`) used by
/// `GeminiStateEngine` for user-ack protection and 2-tick hysteresis.
pub fn analyze_gemini_screen_detailed(
    raw_text: &str,
    prev_state: Option<&str>,
) -> GeminiScreenAnalysis {
    let cleaned = strip_ansi(raw_text);
    analyze_gemini_screen_detailed_clean(&cleaned, prev_state)
}

/// Zero-strip variant used when caller has already stripped ANSI escape sequences once.
pub fn analyze_gemini_screen_detailed_clean(
    cleaned: &str,
    prev_state: Option<&str>,
) -> GeminiScreenAnalysis {
    let non_empty: Vec<&str> = cleaned
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect();

    if non_empty.is_empty() {
        return GeminiScreenAnalysis {
            status: None,
            has_active_input: false,
            has_live_cancel_hint: false,
            has_active_working_signal: false,
            has_active_foreground_shell: false,
            has_background_processes: false,
        };
    }

    // Inspect the bottom ~36 visible lines where Gemini CLI renders prompts, spinners, security warnings, and confirmations
    let tail_start = non_empty.len().saturating_sub(36);
    let tail = &non_empty[tail_start..];
    let tail_lower: Vec<String> = tail.iter().map(|l| l.to_lowercase()).collect();

    // Active input bar in the bottom 10 lines (covers wrapped box borders + cwd/model/context footer + shortcuts/tip)
    let bottom_input_start = tail.len().saturating_sub(10);
    let last_input_idx = tail_lower[bottom_input_start..]
        .iter()
        .enumerate()
        .rev()
        .find(|(_, low)| is_strict_input_bar_line_lower(low))
        .map(|(offset, _)| bottom_input_start + offset);
    let bottom_has_active_input = last_input_idx.is_some();

    // Active spinner / streaming / foreground shell / background process indicators (evaluated before
    // permission prompts so active shell/code output never triggers fake `blocked(permission)`).
    let spinner_start = tail.len().saturating_sub(24);
    let has_live_cancel_hint = tail[spinner_start..]
        .iter()
        .zip(&tail_lower[spinner_start..])
        .any(|(orig, low)| is_live_cancel_status_line(orig, low));
    let has_active_foreground_shell = tail
        .iter()
        .zip(&tail_lower)
        .any(|(orig, low)| is_active_foreground_shell_or_agent_line(orig, low));
    let has_background_processes = has_background_process_summary(&tail_lower);
    let has_waiting_banner = tail_lower[spinner_start..].iter().any(|low| {
        low.contains("waiting for model")
            || (low.len() <= 100
                && (low.starts_with("retrying (")
                    || low.contains("compacting conversation")
                    || (!bottom_has_active_input && low.contains("connecting to mcp servers"))))
    });
    let has_braille_spinner = tail[spinner_start..]
        .iter()
        .any(|orig| starts_with_braille_spinner(orig));
    // While already `working`, scan the entire 36-line tail above the type-ahead input bar so
    // tall 15-line shell output cards never push `⊶ Shell ...` or Braille spinners out of range.
    let has_working_spinner_above_input = if prev_state == Some("working") {
        if let Some(inp_idx) = last_input_idx {
            tail[..inp_idx]
                .iter()
                .zip(&tail_lower[..inp_idx])
                .any(|(orig, low)| {
                    starts_with_braille_spinner(orig) && !is_mcp_background_line(low)
                })
        } else {
            false
        }
    } else {
        false
    };

    // When the idle input bar is visible, require an explicit live cancel hint, foreground shell/agent
    // indicator, or an active non-MCP spinner while already `working`.
    let has_spinner_or_cancel = has_live_cancel_hint
        || has_waiting_banner
        || has_active_foreground_shell
        || (has_braille_spinner && !bottom_has_active_input)
        || has_working_spinner_above_input;

    // 1. Permission / Approval / Security Warning confirmation prompt (bottom 30 lines).
    // Real confirmation dialogs always unmount `LoadingIndicator` (`!has_live_cancel_hint`) and
    // never coexist with an active foreground shell indicator.
    let perm_start = tail_lower.len().saturating_sub(30);
    let perm_window = &tail_lower[perm_start..];
    let has_permission_prompt = if has_live_cancel_hint
        || has_active_foreground_shell
        || last_input_idx == Some(tail_lower.len().saturating_sub(1))
    {
        false
    } else {
        let has_allow_once = perm_window.iter().any(|l| l.contains("allow once"));
        let has_confirm_companion = perm_window.iter().any(|l| {
            l.contains("allow for this session")
                || l.contains("allow for all future")
                || l.contains("suggest changes")
                || l.contains("modify with external editor")
                || l.contains("don't trust")
                || l.contains("ignore (use default policies)")
                || l.contains("(esc)")
                || l.contains("no, cancel")
                || l.contains("yes, proceed")
                || l.contains("proceed anyway")
                || l.contains("yes, allow")
                || l.contains("yes, run")
                || l.contains("keep loop detection")
                || l.contains("disable loop detection")
                || l.contains("accept and load")
        });
        let has_live_option_cursor_in_window = tail[perm_start..].iter().any(|orig| {
            let inner = trim_box_borders(orig);
            (inner.starts_with('●') || inner.starts_with('❯') || inner.starts_with('○'))
                && is_confirmation_option_line(&inner.to_lowercase())
        });
        let has_unambiguous_permission_prompt = perm_window.iter().any(|l| {
            l.contains("yes, allow once")
                || l.contains("yes, allow always")
                || l.contains("yes, allow for this session")
                || l.contains("allow for this session")
                || l.contains("allow always")
                || l.contains("do you want to allow")
                || l.contains("allow this tool")
                || l.contains("run this command?")
                || l.contains("execute this command?")
                || l.contains("waiting for confirmation")
                || l.contains("yes, proceed")
                || l.contains("yes, run")
                || l.contains("proceed anyway")
                || l.contains("allow execution of")
                || l.contains("apply this change?")
                || l.contains("waiting for user confirmation")
                || l.contains("waiting for your confirmation")
                || l.contains("allow access to the following")
                || l.contains("do you trust the files in this folder")
                || l.contains("do you trust this folder")
                || l.contains("trust folder (")
                || l.contains("trust parent folder")
                || l.contains("do you want to accept and load")
                || l.contains("a potential loop was detected")
                || l.contains("keep loop detection enabled")
        });
        // Prose-prone warning phrases require confirmation choices in `perm_window` so normal
        // code diffs / test logs mentioning "high risk" or "security warning" never false-trigger.
        let has_warning_banner_prompt = perm_window.iter().any(|l| {
            l.contains("critical security warning")
                || l.contains("security warning")
                || l.contains("untrusted command flags")
                || l.contains("potentially dangerous")
                || l.contains("potentially unsafe")
                || l.contains("high risk")
                || l.contains("build file modification")
                || l.contains("caution: build configuration")
                || l.contains("deceptive url")
                || l.contains("prompt injection")
                || l.contains("policies detected")
                || l.contains("accept and load")
                || l.contains("do you want to proceed")
                || l.contains("confirm execution")
        });
        let matched_prompt = has_unambiguous_permission_prompt
            || (has_allow_once && (has_confirm_companion || has_live_option_cursor_in_window))
            || (has_warning_banner_prompt
                && (has_confirm_companion || has_allow_once || has_live_option_cursor_in_window));
        if !matched_prompt {
            false
        } else {
            let last_perm_idx = perm_window
                .iter()
                .enumerate()
                .rev()
                .find(|(_, l)| {
                    is_confirmation_option_line(l)
                        || l.contains("allow execution of")
                        || l.contains("do you want to proceed")
                        || l.contains("apply this change?")
                        || l.contains("waiting for user confirmation")
                        || l.contains("waiting for your confirmation")
                        || l.contains("critical security warning")
                        || l.contains("security warning")
                        || l.contains("untrusted command flags")
                        || l.contains("potentially dangerous")
                        || l.contains("potentially unsafe")
                        || l.contains("high risk")
                        || l.contains("confirm execution")
                        || l.contains("build file modification")
                        || l.contains("caution: build configuration")
                        || l.contains("deceptive url")
                        || l.contains("allow access to the following")
                        || l.contains("do you trust the files in this folder")
                        || l.contains("trust folder (")
                        || l.contains("don't trust")
                        || l.contains("policies detected")
                        || l.contains("accept and load")
                        || l.contains("a potential loop was detected")
                        || l.contains("keep loop detection enabled")
                })
                .map(|(offset, _)| perm_start + offset);

            let input_supersedes_perm = match (last_input_idx, last_perm_idx) {
                (Some(inp), Some(perm)) if inp > perm => {
                    // If a live cursor-marked confirmation option sits right above the input box
                    // with no completion output in between (modern Gemini CLI overlay), keep blocked.
                    let has_live_option_cursor = tail[perm_start..=perm].iter().any(|orig| {
                        let inner = trim_box_borders(orig);
                        (inner.starts_with('●') || inner.starts_with('❯') || inner.starts_with('○'))
                            && is_confirmation_option_line(&inner.to_lowercase())
                    });
                    let has_output_between = tail[(perm + 1)..inp].iter().any(|orig| {
                        let inner = trim_box_borders(orig);
                        !inner.is_empty()
                    });
                    !(has_live_option_cursor && !has_output_between)
                }
                (Some(_), None) => true,
                _ => false,
            };
            !input_supersedes_perm
        }
    };

    if has_permission_prompt {
        let orig_window = &tail[perm_start..];
        let msg = orig_window
            .iter()
            .zip(perm_window.iter())
            .find(|(_, low)| {
                low.contains("critical security warning")
                    || low.contains("security warning")
                    || low.contains("potentially dangerous")
                    || low.contains("potentially unsafe")
                    || low.contains("high risk")
                    || low.contains("confirm execution")
                    || low.contains("caution: build configuration")
                    || low.contains("deceptive url")
                    || low.contains("policies detected")
                    || low.contains("potential loop was detected")
                    || low.contains("do you trust")
                    || low.contains("allow execution")
                    || low.contains("do you want to proceed")
                    || low.contains("apply this change")
                    || low.contains("allow access to the following")
                    || low.contains("waiting for user confirmation")
                    || low.contains("waiting for your confirmation")
            })
            .map(|(orig, _)| *orig)
            .unwrap_or("Approval required")
            .chars()
            .take(120)
            .collect::<String>();

        return GeminiScreenAnalysis {
            status: Some((
                Status {
                    state: "blocked".to_string(),
                    app: Some("gemini".to_string()),
                    kind: Some("permission".to_string()),
                    msg: Some(msg),
                    progress: None,
                    title: None,
                },
                false,
            )),
            has_active_input: bottom_has_active_input,
            has_live_cancel_hint,
            has_active_working_signal: false,
            has_active_foreground_shell,
            has_background_processes,
        };
    }

    // 2. Active working / streaming spinner / executing shell or subagent
    if has_spinner_or_cancel {
        let msg = tail
            .iter()
            .zip(&tail_lower)
            .rev()
            .find(|(orig, low)| {
                is_live_cancel_status_line(orig, low)
                    || is_active_foreground_shell_or_agent_line(orig, low)
                    || low.contains("waiting for model")
                    || (!bottom_has_active_input && low.contains("connecting to mcp servers"))
                    || (!bottom_has_active_input && starts_with_braille_spinner(orig))
                    || (has_working_spinner_above_input
                        && starts_with_braille_spinner(orig)
                        && !is_mcp_background_line(low))
            })
            .map(|(l, _)| {
                trim_box_borders(l)
                    .trim_start_matches(|c: char| is_spinner_char(c) || c == ' ')
                    .chars()
                    .take(100)
                    .collect::<String>()
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Working...".to_string());

        return GeminiScreenAnalysis {
            status: Some((
                Status {
                    state: "working".to_string(),
                    app: Some("gemini".to_string()),
                    kind: None,
                    msg: Some(msg),
                    progress: None,
                    title: None,
                },
                false,
            )),
            has_active_input: bottom_has_active_input,
            has_live_cancel_hint,
            has_active_working_signal: true,
            has_active_foreground_shell,
            has_background_processes,
        };
    }

    // 3. Fatal API / auth error banner on bottom 4 lines (never re-trigger if already idle/done at prompt)
    if !bottom_has_active_input {
        let recent_tail = &tail_lower[tail_lower.len().saturating_sub(4)..];
        if let Some(err_line) = recent_tail.iter().rev().find(|l| {
            let is_explicit_err_prefix = l.starts_with("error:")
                || l.starts_with("api error:")
                || l.starts_with("✕")
                || l.starts_with("✖")
                || l.starts_with("✗")
                || l.starts_with("[error]");
            let is_fatal_banner = l.contains("429 too many requests")
                || l.contains("quota exceeded")
                || l.contains("authentication failed")
                || l.contains("no longer supported");
            is_fatal_banner || (is_explicit_err_prefix && l.contains("api error"))
        }) {
            return GeminiScreenAnalysis {
                status: Some((
                    Status {
                        state: "error".to_string(),
                        app: Some("gemini".to_string()),
                        kind: None,
                        msg: Some(err_line.chars().take(120).collect()),
                        progress: None,
                        title: None,
                    },
                    false,
                )),
                has_active_input: bottom_has_active_input,
                has_live_cancel_hint,
                has_active_working_signal: false,
                has_active_foreground_shell,
                has_background_processes,
            };
        }
    }

    // 4. Transition from `working` back to idle prompt -> `done` (increment synthetic turn)
    if prev_state == Some("working") && bottom_has_active_input {
        return GeminiScreenAnalysis {
            status: Some((
                Status {
                    state: "done".to_string(),
                    app: Some("gemini".to_string()),
                    kind: None,
                    msg: Some("Turn complete".to_string()),
                    progress: None,
                    title: None,
                },
                true,
            )),
            has_active_input: bottom_has_active_input,
            has_live_cancel_hint,
            has_active_working_signal: false,
            has_active_foreground_shell,
            has_background_processes,
        };
    }

    GeminiScreenAnalysis {
        status: None,
        has_active_input: bottom_has_active_input,
        has_live_cancel_hint,
        has_active_working_signal: false,
        has_active_foreground_shell,
        has_background_processes,
    }
}

/// Lightweight Layer-2 screen analyzer for Gemini CLI terminals.
/// Used purely as a zero-overhead fallback when hooks are uninstalled or
/// no hook event was received. Never spawns processes or sends RPCs.
pub fn analyze_gemini_screen(
    raw_text: &str,
    prev_state: Option<&str>,
) -> Option<(Status, bool)> {
    analyze_gemini_screen_detailed(raw_text, prev_state).status
}

#[cfg(test)]
#[path = "screen_tests.rs"]
mod tests;
