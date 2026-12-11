use super::{analyze_gemini_screen, analyze_gemini_screen_detailed};

#[test]
fn detects_legacy_tool_permission_prompt_as_blocked_permission() {
    let screen = "\
╭──────────────────────────────────────────────╮
│ Allow execution of: run_shell_command?       │
│ ● 1. Yes, allow once                         │
│   2. Yes, allow always                       │
│   3. No (esc)                                │
╰──────────────────────────────────────────────╯";
    let (status, bump_turn) = analyze_gemini_screen(screen, Some("working")).unwrap();
    assert_eq!(status.state, "blocked");
    assert_eq!(status.kind.as_deref(), Some("permission"));
    assert_eq!(status.app.as_deref(), Some("gemini"));
    assert!(!bump_turn);
}

#[test]
fn detects_modern_v03x_multiline_allow_once_confirmation() {
    let screen = "\
Apply this change?
  Allow once
  Allow for this session
  Allow for this file in all future sessions
  Modify with external editor
  No, suggest changes (esc)";
    let (status, bump_turn) = analyze_gemini_screen(screen, Some("working")).unwrap();
    assert_eq!(status.state, "blocked");
    assert_eq!(status.kind.as_deref(), Some("permission"));
    assert_eq!(status.msg.as_deref(), Some("Apply this change?"));
    assert!(!bump_turn);
}

#[test]
fn detects_modern_confirmation_without_header_via_option_pair() {
    let screen = "  ● Allow once\n    Allow for this session\n    No, suggest changes (esc)\n";
    let (status, _) = analyze_gemini_screen(screen, Some("working")).unwrap();
    assert_eq!(status.state, "blocked");
    assert_eq!(status.kind.as_deref(), Some("permission"));
}

#[test]
fn ignores_historical_permission_in_scrollback_once_input_prompt_returns() {
    let screen = "\
Allow execution of: npm test
  Allow once
  Allow for this session
✓ All 76 tests passed!
> Type your message or @path/to/file
";
    let (status, bump_turn) = analyze_gemini_screen(screen, Some("working")).unwrap();
    assert_eq!(status.state, "done");
    assert!(bump_turn);
}

#[test]
fn parses_ansi_colored_pty_spinner_and_cancel_hint() {
    let screen = "\x1b[36mAnalyzing src/App.tsx\x1b[0m\n\x1b[1;33m⠋ Thinking...\x1b[0m (esc to cancel, 6s)\n";
    let (status, bump_turn) = analyze_gemini_screen(screen, None).unwrap();
    assert_eq!(status.state, "working");
    assert!(!bump_turn);
}

#[test]
fn detects_waiting_for_model_and_mcp_connecting_as_working() {
    let s1 = "Waiting for model...\n";
    assert_eq!(analyze_gemini_screen(s1, None).unwrap().0.state, "working");

    let s2 = "Connecting to MCP servers... (1/2)\n";
    assert_eq!(analyze_gemini_screen(s2, None).unwrap().0.state, "working");
}

#[test]
fn detects_working_to_done_transition_when_prompt_returns() {
    let screen = "Done! Updated the files cleanly.\n\n> Type your message or @path/to/file\n";
    let (status, bump_turn) = analyze_gemini_screen(screen, Some("working")).unwrap();
    assert_eq!(status.state, "done");
    assert!(bump_turn);
}

#[test]
fn returns_none_on_steady_idle_prompt_to_avoid_status_churn() {
    let screen = "Welcome to Gemini CLI\n> Type your message or @path/to/file\n";
    assert!(analyze_gemini_screen(screen, None).is_none());
    assert!(analyze_gemini_screen(screen, Some("idle")).is_none());
    assert!(analyze_gemini_screen(screen, Some("done")).is_none());
}

#[test]
fn detects_api_quota_auth_and_deprecated_errors() {
    for line in [
        "Error: 429 Too Many Requests - Quota exceeded\n",
        "API Error: internal server failure\n",
        "Authentication failed: token expired\n",
        "This login method is no longer supported\n",
    ] {
        let (status, bump) = analyze_gemini_screen(line, Some("working")).unwrap();
        assert_eq!(status.state, "error");
        assert!(!bump);
    }
}

#[test]
fn adversarial_radio_cursor_gt_or_chevron_on_allow_once_still_detects_blocked() {
    for cursor in [">", "❯", "●"] {
        let screen = format!(
            "Apply this change?\n{} Allow once\n  Allow for this session\n  No, suggest changes (esc)\n",
            cursor
        );
        let (status, bump) = analyze_gemini_screen(&screen, Some("working")).unwrap();
        assert_eq!(status.state, "blocked", "failed for cursor '{}'", cursor);
        assert_eq!(status.kind.as_deref(), Some("permission"));
        assert!(!bump);
    }
}

#[test]
fn adversarial_code_diff_gt_lines_do_not_falsely_trigger_done_while_working() {
    let screen = "\
Checking diff:
> const port = 8080;
> export function start() {}
";
    assert!(analyze_gemini_screen(screen, Some("working")).is_none());
}

#[test]
fn despair_prose_mentioning_api_error_before_prompt_triggers_done_not_error() {
    let screen = "\
I fixed the API error handling in src/client.ts and added retries.
Let me know if you want unit tests too.

> Type your message or @path/to/file
";
    let (status, bump_turn) = analyze_gemini_screen(screen, Some("working")).unwrap();
    assert_eq!(status.state, "done");
    assert!(bump_turn);
}

#[test]
fn despair_survives_empty_null_bytes_broken_ansi_and_50k_line_flood_fast() {
    assert!(analyze_gemini_screen("", Some("working")).is_none());
    assert!(analyze_gemini_screen("\0\0\x1b[999;broken\0", Some("working")).is_none());

    let mut flood = String::with_capacity(50_000 * 30);
    for i in 0..50_000 {
        flood.push_str(&format!("log line {} normal output\n", i));
    }
    flood.push_str("⠋ Thinking... (esc to cancel, 9s)\n");

    let start = std::time::Instant::now();
    let (status, bump) = analyze_gemini_screen(&flood, None).unwrap();
    let elapsed = start.elapsed();
    assert_eq!(status.state, "working");
    assert!(!bump);
    assert!(
        elapsed.as_millis() < 250,
        "50k-line flood took too long: {}ms",
        elapsed.as_millis()
    );
}

#[test]
fn detects_dynamic_braille_spinner_and_ignores_press_ctrl_c_during_working() {
    // Dynamic Gemini CLI spinner phrase outside hardcoded 7 words
    let s1 = "⠙ Analyzing repository architecture...\nPress Ctrl+C again to exit\n";
    let (st1, bump1) = analyze_gemini_screen(s1, Some("working")).unwrap();
    assert_eq!(st1.state, "working");
    assert!(!bump1);

    // Press Ctrl+C exit hint alone without strict input prompt must NEVER trigger `done` while working
    let s2 = "Running tool output...\nPress Ctrl+C again to exit\n";
    assert!(analyze_gemini_screen(s2, Some("working")).is_none());
}

#[test]
fn boxed_input_bar_above_4_line_footer_is_recognized_as_active_input_and_suppresses_mcp_braille_false_working() {
    // Real Gemini CLI layout: boxed input bar sits 4-5 lines above the bottom footer!
    let idle_with_4_line_footer = "\
✦ Finished implementing the requested changes.
⠋ Connecting to MCP servers... (background check)
╭──────────────────────────────────────────────────────────────────╮
│ >   Type your message or @path/to/file                           │
╰──────────────────────────────────────────────────────────────────╯
~/project (main*)        no sandbox (see /docs)   gemini-2.5-pro (98% context left)
Using: 1 GEMINI.md file | 2 MCP servers
? for shortcuts          Ctrl+C to exit
";
    let detailed = analyze_gemini_screen_detailed(idle_with_4_line_footer, Some("idle"));
    assert!(detailed.has_active_input);
    assert!(
        detailed.status.is_none(),
        "idle screen with 4-line footer & background MCP/Braille must NEVER trigger working!"
    );

    // Same boxed layout while transitioning out of `working` -> cleanly resolves to `done`!
    let done_check = analyze_gemini_screen_detailed(idle_with_4_line_footer, Some("working"));
    let (st, bump) = done_check.status.expect("working -> done must trigger");
    assert_eq!(st.state, "done");
    assert!(bump);
}

#[test]
fn active_live_cancel_spinner_above_boxed_input_bar_still_detects_working() {
    let working_with_input_bar = "\
⠋ Analyzing src/gemini/state.rs... (esc to cancel, 4s)
╭──────────────────────────────────────────────────────────────────╮
│ >   Type your message or @path/to/file                           │
╰──────────────────────────────────────────────────────────────────╯
~/project (main*)        no sandbox (see /docs)   gemini-2.5-pro (98% context left)
";
    let detailed = analyze_gemini_screen_detailed(working_with_input_bar, Some("idle"));
    assert!(detailed.has_active_input);
    assert!(detailed.has_live_cancel_hint);
    let (st, bump) = detailed.status.expect("genuine live cancel spinner must detect working");
    assert_eq!(st.state, "working");
    assert!(!bump);
}

#[test]
fn long_prose_mentioning_esc_to_cancel_on_idle_screen_does_not_false_trigger_working() {
    let screen = "\
In this modal component, users can press Esc to cancel editing or click the close button in the top-right header to dismiss safely.
╭──────────────────────────────────────────────────────────────────╮
│ >   Type your message or @path/to/file                           │
╰──────────────────────────────────────────────────────────────────╯
~/project (main*)   gemini-2.5-pro (99% context left)
";
    assert!(analyze_gemini_screen(screen, Some("idle")).is_none());
}

#[test]
fn detects_tall_boxed_critical_security_warning_prompt_as_blocked_permission() {
    let mut screen = String::from(
        "╭────────────────────────────────────────────────────────────────────────╮\n\
         │ ⚠ Critical Security Warning: Potentially Dangerous Command             │\n",
    );
    for i in 0..16 {
        screen.push_str(&format!("│   arg line {}: --flag=value                                           │\n", i));
    }
    screen.push_str(
        "│ ● 1. No, cancel (esc)                                                  │\n\
         │ ○ 2. Yes, proceed anyway                                               │\n\
         ╰────────────────────────────────────────────────────────────────────────╯\n",
    );
    let (status, bump_turn) = analyze_gemini_screen(&screen, Some("working")).unwrap();
    assert_eq!(status.state, "blocked");
    assert_eq!(status.kind.as_deref(), Some("permission"));
    assert!(!bump_turn);
}

#[test]
fn detects_active_input_bar_above_wrapped_narrow_footer() {
    let screen = "\
Done implementing the feature.
╭────────────────────────────────────╮
│ > Type your message or @path       │
╰────────────────────────────────────╯
~/very/long/project/worktree/path
(feat/my-branch*)  no sandbox
gemini-2.5-pro (92% context left)
YOLO mode enabled
Press Ctrl+C to exit
Tip: use /help for commands
";
    let (status, bump_turn) = analyze_gemini_screen(screen, Some("working")).unwrap();
    assert_eq!(status.state, "done");
    assert!(bump_turn);
}

#[test]
fn detects_working_spinner_11_lines_above_bottom_with_boxed_input_and_tall_footer() {
    let screen = "\
⠋ Running test suite... (esc to cancel, 12s)
╭────────────────────────────────────╮
│ > Type your message or @path       │
╰────────────────────────────────────╯
~/very/long/project/worktree/path
(feat/my-branch*)  no sandbox
gemini-2.5-pro (92% context left)
Using: 2 GEMINI.md files | 3 MCP servers
YOLO mode enabled
Press Ctrl+C to exit
Tip: use /help for commands
";
    let (status, bump_turn) = analyze_gemini_screen(screen, Some("working")).unwrap();
    assert_eq!(status.state, "working");
    assert!(!bump_turn);

    // Also keep `working` when a non-MCP Braille spinner sits directly above the boxed input bar
    let spinner_only = "\
⠹ Applying edits to src/App.tsx...
╭────────────────────────────────────╮
│ > Type your message or @path       │
╰────────────────────────────────────╯
~/project (main*)   gemini-2.5-pro (95% context left)
";
    let (st2, bump2) = analyze_gemini_screen(spinner_only, Some("working")).unwrap();
    assert_eq!(st2.state, "working");
    assert!(!bump2);
}

#[test]
fn detects_spinner_10_lines_above_input_behind_tall_tool_card_and_geometric_spinner() {
    let tall_tool_working = "\
⠋ Running cargo test...
╭─ Tool output ──────────────────────╮
│ running 42 tests                   │
│ test a ... ok                      │
│ test b ... ok                      │
│ test c ... ok                      │
│ test d ... ok                      │
│ test e ... ok                      │
│ test f ... ok                      │
╰────────────────────────────────────╯
╭────────────────────────────────────╮
│ > Type your message or @path       │
╰────────────────────────────────────╯
~/project (main*)   gemini-2.5-pro (94% context left)
";
    let d1 = analyze_gemini_screen_detailed(tall_tool_working, Some("working"));
    assert!(d1.has_active_working_signal);
    assert_eq!(d1.status.as_ref().unwrap().0.state, "working");

    let geo_spinner = "◐ Synthesizing final answer... (esc to cancel, 18s)\n> Type your message\n";
    let d2 = analyze_gemini_screen_detailed(geo_spinner, Some("done"));
    assert!(d2.has_live_cancel_hint);
    assert_eq!(d2.status.as_ref().unwrap().0.state, "working");
}

#[test]
fn confirmation_dialog_above_visible_input_bar_stays_blocked_permission() {
    let screen = "\
╭────────────────────────────────────────────────────────╮
│ Allow execution of: 'git diff --stat'?                 │
│ ● 1. Yes, allow once                                   │
│ ○ 2. Yes, allow always                                 │
│ ○ 3. No (esc)                                          │
╰────────────────────────────────────────────────────────╯
╭────────────────────────────────────────────────────────╮
│ > Type your message or @path/to/file                   │
╰────────────────────────────────────────────────────────╯
~/project (main*)   gemini-2.5-pro (95% context left)
";
    let (status, bump_turn) = analyze_gemini_screen(screen, Some("working")).unwrap();
    assert_eq!(status.state, "blocked");
    assert_eq!(status.kind.as_deref(), Some("permission"));
    assert!(!bump_turn);
}
