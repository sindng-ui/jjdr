use super::*;
use crate::gemini::bridge::map_hook_packet_to_status;
use crate::gemini::screen::analyze_gemini_screen_detailed;
use crate::gemini::GeminiHookPacket;
use crate::git::worktree::normalize_path;
use crate::herdr::types::Foreground;

fn make_gemini_term(addr: &str, cwd: &str) -> Terminal {
    let mut labels = HashMap::new();
    labels.insert("jjdr.agent".into(), "gemini".into());
    labels.insert("jjdr.worktree".into(), normalize_path(cwd));
    Terminal {
        address: addr.into(),
        name: Some(format!("sess-{}", addr)),
        labels,
        argv: vec!["gemini".into()],
        cwd: cwd.into(),
        state: "live".into(),
        created_ms: 1_000,
        finished_ms: None,
        exit_code: None,
        signal: None,
        screen: String::new(),
        cols: 120,
        rows: 40,
        status: None,
        status_ms: None,
        turn: 0,
        title: String::new(),
        template: None,
        keep: true,
        pid: Some(42),
        parent: None,
        reason: None,
        foreground: None,
    }
}

fn hook_before_agent(engine: &mut GeminiStateEngine, map: &mut HashMap<String, Terminal>, addr: &str, ts: u64) {
    let (st, bump) = map_hook_packet_to_status(&GeminiHookPacket {
        hook_event_name: "BeforeAgent".into(),
        ..Default::default()
    })
    .unwrap();
    let out = engine
        .apply_hook_event(map, addr, "", "", st, bump, ts, GeminiStatusSource::Hook, "BeforeAgent")
        .expect("BeforeAgent must match");
    assert!(out.mutated_terminal);
}

fn hook_after_agent(
    engine: &mut GeminiStateEngine,
    map: &mut HashMap<String, Terminal>,
    addr: &str,
    msg: &str,
    ts: u64,
) -> ApplyEventOutcome {
    let (st, bump) = map_hook_packet_to_status(&GeminiHookPacket {
        hook_event_name: "AfterAgent".into(),
        prompt_response: msg.into(),
        ..Default::default()
    })
    .unwrap();
    engine
        .apply_hook_event(map, addr, "", "", st, bump, ts, GeminiStatusSource::Hook, "AfterAgent")
        .expect("AfterAgent must queue")
}

#[test]
fn silent_shell_with_tab_to_focus_and_toggle_spinner_never_triggers_done_past_two_minutes() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-shell".into(), make_gemini_term("t-shell", "K:\\proj\\wt"));
    hook_before_agent(&mut engine, &mut map, "t-shell", 1_000);

    // Exact Gemini CLI v0.71.1 layout 5s after shell goes quiet:
    // LoadingIndicator (Braille spinner + esc to cancel) is REPLACED by `! Shell awaiting input (Tab to focus)`,
    // while the shell card header displays the 2-frame toggle spinner `⊶` / `⊷` and bottom InputPrompt stays visible.
    let shell_screen = "\
╭──────────────────────────────────────────────────────────────────╮
│ ⊶ Shell cargo test --workspace                                  │
│   Compiling jjdr v0.7.20                                        │
│   Running unittests src/lib.rs                                  │
╰──────────────────────────────────────────────────────────────────╯
! Shell awaiting input (Tab to focus)
╭──────────────────────────────────────────────────────────────────╮
│ >   Type your message or @path/to/file                           │
╰──────────────────────────────────────────────────────────────────╯
~/proj/wt (main*)   no sandbox   gemini-2.5-pro (96% context left)
";
    for ts in [10_000, 50_000, 70_000, 95_000, 130_000, 180_000] {
        let res = engine.apply_screen_fallback(&mut map, "t-shell", shell_screen, ts);
        assert!(res.is_none(), "must NEVER transition to done at ts={}", ts);
        assert_eq!(map["t-shell"].status.as_ref().unwrap().state, "working");
        assert_eq!(map["t-shell"].turn, 0);
    }
}

#[test]
fn shell_30s_inactivity_action_required_title_vetoes_done_without_fake_blocked() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    let mut term = make_gemini_term("t-sh30", "K:\\proj\\wt");
    term.title = "\u{270B}  Action Required (wt)".into();
    map.insert("t-sh30".into(), term);
    hook_before_agent(&mut engine, &mut map, "t-sh30", 1_000);

    // Even if `observe_native_terminal` sees `✋ Action Required`, it must NOT force `blocked`
    // and must keep vetoing `done` even on a quiet screen past 45s+20s!
    let mut snapshot = map["t-sh30"].clone();
    engine.observe_native_terminal(&mut snapshot, 35_000);
    assert_eq!(snapshot.status.as_ref().unwrap().state, "working");

    let quiet_shell_tail = "\
   Compiling heavy_crate v1.0.0
╭──────────────────────────────────────────────────────────────────╮
│ >   Type your message or @path/to/file                           │
╰──────────────────────────────────────────────────────────────────╯
";
    for ts in [50_000, 60_000, 75_000, 95_000] {
        assert!(engine
            .apply_screen_fallback(&mut map, "t-sh30", quiet_shell_tail, ts)
            .is_none());
        assert_eq!(map["t-sh30"].status.as_ref().unwrap().state, "working");
        assert_eq!(map["t-sh30"].turn, 0);
    }
}

#[test]
fn osc0_working_and_silent_working_titles_veto_all_done_paths_and_self_heal_done() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    let mut term = make_gemini_term("t-title", "K:\\proj\\wt");
    term.title = "\u{23F2}  Working\u{2026} (wt)".into();
    map.insert("t-title".into(), term);
    hook_before_agent(&mut engine, &mut map, "t-title", 1_000);

    // AfterAgent arrives while OSC 0 title still says `⏲ Working…` -> held and eventually cancelled!
    let queued = hook_after_agent(&mut engine, &mut map, "t-title", "Intermediate", 5_000);
    assert!(!queued.mutated_terminal);
    assert!(queued.verify_done_after_ms.is_some());
    assert_eq!(map["t-title"].status.as_ref().unwrap().state, "working");

    let plain_prompt = "Some output\n> Type your message or @path/to/file\n";
    assert!(engine.apply_screen_fallback(&mut map, "t-title", plain_prompt, 8_000).is_none());
    assert!(engine.has_pending_done("t-title"));
    // Past AFTER_AGENT_BUSY_CANCEL_MS (15s) while title still busy -> cancels stale pending AfterAgent
    assert!(engine.apply_screen_fallback(&mut map, "t-title", plain_prompt, 21_000).is_none());
    assert!(!engine.has_pending_done("t-title"));
    assert_eq!(map["t-title"].status.as_ref().unwrap().state, "working");

    // If an unacked `done` somehow exists and title flips to `✦ Working…`, `observe_native_terminal` self-heals!
    engine.apply_event(
        &mut map,
        "t-title",
        "",
        "",
        Status {
            state: "done".into(),
            app: Some("gemini".into()),
            kind: None,
            msg: Some("Premature".into()),
            progress: None,
            title: None,
        },
        true,
        25_000,
        GeminiStatusSource::Hook,
        "AfterAgent",
    );
    assert_eq!(map["t-title"].status.as_ref().unwrap().state, "done");
    let mut healed = map["t-title"].clone();
    healed.title = "\u{2726}  Running tests (wt)".into();
    engine.observe_native_terminal(&mut healed, 26_000);
    assert_eq!(healed.status.as_ref().unwrap().state, "working");
    assert_eq!(healed.turn, 1);
}

#[test]
fn after_agent_followed_by_auto_nudge_before_agent_never_flashes_done() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-nudge".into(), make_gemini_term("t-nudge", "K:\\proj\\wt"));
    hook_before_agent(&mut engine, &mut map, "t-nudge", 1_000);

    // Model returns empty response after tool -> Gemini CLI fires AfterAgent then immediately auto-nudges
    let queued = hook_after_agent(&mut engine, &mut map, "t-nudge", "[no response text]", 10_000);
    assert!(!queued.mutated_terminal);
    assert_eq!(map["t-nudge"].status.as_ref().unwrap().state, "working");
    assert_eq!(map["t-nudge"].turn, 0);

    // 800ms later, continuation BeforeAgent arrives -> pending AfterAgent is cancelled with zero `done` flash!
    hook_before_agent(&mut engine, &mut map, "t-nudge", 10_800);
    assert!(!engine.has_pending_done("t-nudge"));
    assert_eq!(map["t-nudge"].status.as_ref().unwrap().state, "working");
    assert_eq!(map["t-nudge"].turn, 0);
}

#[test]
fn after_agent_holds_while_output_moves_and_commits_after_quiet_confirm() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    let mut term = make_gemini_term("t-quiet", "K:\\proj\\wt");
    term.title = "\u{25C7}  Ready (wt)".into();
    map.insert("t-quiet".into(), term);
    hook_before_agent(&mut engine, &mut map, "t-quiet", 1_000);

    let queued = hook_after_agent(&mut engine, &mut map, "t-quiet", "All 42 tests passed!", 10_000);
    assert!(!queued.mutated_terminal);
    assert!(engine.has_pending_done("t-quiet"));

    // Terminal output is still streaming -> must keep holding in `working`!
    assert!(engine
        .apply_screen_fallback(&mut map, "t-quiet", "Streaming line 1\n> Type your message\n", 10_500)
        .is_none());
    assert!(engine
        .apply_screen_fallback(&mut map, "t-quiet", "Streaming line 2\n> Type your message\n", 12_000)
        .is_none());
    assert_eq!(map["t-quiet"].status.as_ref().unwrap().state, "working");

    // Output settles cleanly: 2 identical reads >= 2.5s apart -> commits `done` with original AfterAgent msg!
    let final_screen = "All 42 tests passed!\n> Type your message or @path/to/file\n";
    assert!(engine
        .apply_screen_fallback(&mut map, "t-quiet", final_screen, 13_000)
        .is_none());
    let committed = engine.apply_screen_fallback(&mut map, "t-quiet", final_screen, 15_600);
    assert_eq!(committed, Some(("t-quiet".into(), true)));
    assert_eq!(map["t-quiet"].status.as_ref().unwrap().state, "done");
    assert_eq!(
        map["t-quiet"].status.as_ref().unwrap().msg.as_deref(),
        Some("All 42 tests passed!")
    );
    assert_eq!(map["t-quiet"].turn, 1);
    assert!(!engine.has_pending_done("t-quiet"));
}

#[test]
fn after_agent_with_background_process_holds_during_output_and_settles_after_6s_quiet() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    let mut term = make_gemini_term("t-bg", "K:\\proj\\wt");
    term.title = "\u{25C7}  Ready (wt)".into();
    map.insert("t-bg".into(), term);
    hook_before_agent(&mut engine, &mut map, "t-bg", 1_000);
    hook_after_agent(&mut engine, &mut map, "t-bg", "Started dev server in background.", 5_000);

    let bg_screen = "\
Started dev server in background.
╭──────────────────────────────────────────────────────────────────╮
│ >   Type your message or @path/to/file                           │
╰──────────────────────────────────────────────────────────────────╯
1 GEMINI.md file · 1 Background process
";
    // Still held at 2.6s (normal window is 2.5s, bg requires 6s / 3 samples)
    assert!(engine.apply_screen_fallback(&mut map, "t-bg", bg_screen, 6_000).is_none());
    assert!(engine.apply_screen_fallback(&mut map, "t-bg", bg_screen, 8_600).is_none());
    assert_eq!(map["t-bg"].status.as_ref().unwrap().state, "working");

    // Settles cleanly after 6s + 3rd quiet sample (no permanent dev-server deadlock!)
    let done = engine.apply_screen_fallback(&mut map, "t-bg", bg_screen, 12_200);
    assert!(done.is_some());
    assert_eq!(map["t-bg"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-bg"].turn, 1);
}

#[test]
fn two_frame_toggle_spinner_identical_frame_sampling_cannot_trigger_done() {
    let screen_frame_a = "\
╭────────────────────────────────────────────────────────╮
│ ⊶ Shell npm run build                                  │
│   vite v6.0 building for production...                 │
╰────────────────────────────────────────────────────────╯
╭────────────────────────────────────────────────────────╮
│ >   Type your message or @path/to/file                 │
╰────────────────────────────────────────────────────────╯
";
    let analysis = analyze_gemini_screen_detailed(screen_frame_a, Some("working"));
    assert!(analysis.has_active_foreground_shell);
    assert!(analysis.has_active_working_signal);
    assert_eq!(analysis.status.as_ref().unwrap().0.state, "working");

    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-tog".into(), make_gemini_term("t-tog", "K:\\proj\\wt"));
    hook_before_agent(&mut engine, &mut map, "t-tog", 1_000);

    // Even if every poll lands on identical `⊶` frame, `done` NEVER fires!
    for ts in [50_000, 60_000, 75_000, 95_000] {
        assert!(engine
            .apply_screen_fallback(&mut map, "t-tog", screen_frame_a, ts)
            .is_none());
        assert_eq!(map["t-tog"].status.as_ref().unwrap().state, "working");
    }
}

#[test]
fn shell_or_diff_output_with_high_risk_or_security_warning_never_triggers_fake_blocked() {
    // 1) Normal diff/code output containing warning phrases without confirmation options
    let diff_output = "\
Running git diff on src-tauri/src/gemini/screen.rs
+ || l.contains(\"critical security warning\")
+ || l.contains(\"high risk\")
+ || l.contains(\"do you want to proceed\")
+ // Note: potentially dangerous commands need review
";
    let a1 = analyze_gemini_screen_detailed(diff_output, Some("working"));
    assert!(
        a1.status.as_ref().map(|(s, _)| s.state.as_str()) != Some("blocked"),
        "prose/diff warning phrases must NOT trigger fake blocked: {:?}",
        a1.status
    );

    // 2) Active cancel hint coexisting with warning text -> NEVER blocked
    let working_with_warning = "\
Security warning found in audit log: high risk dependency
⠋ Analyzing audit findings... (esc to cancel, 12s)
";
    let a2 = analyze_gemini_screen_detailed(working_with_warning, Some("working"));
    assert_eq!(a2.status.as_ref().unwrap().0.state, "working");

    // 3) Real Critical Security Warning dialog with radio options -> MUST still trigger blocked(permission)!
    let real_dialog = "\
╭──────────────────────────────────────────────────────────────────╮
│ ⚠ Critical Security Warning: Potentially Dangerous Command       │
│ ● 1. No, cancel (esc)                                            │
│ ○ 2. Yes, proceed anyway                                         │
╰──────────────────────────────────────────────────────────────────╯
";
    let a3 = analyze_gemini_screen_detailed(real_dialog, Some("working"));
    let (st, bump) = a3.status.expect("real security dialog must block");
    assert_eq!(st.state, "blocked");
    assert_eq!(st.kind.as_deref(), Some("permission"));
    assert!(!bump);
}

#[test]
fn fast_turn_done_does_not_fire_on_prompt_echo_at_1_5s_and_completes_after_quiescence() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-fast".into(), make_gemini_term("t-fast", "K:\\proj\\wt"));

    let screen_v1 = "Answer 1\n> Type your message\n~/wt";
    engine.apply_screen_fallback(&mut map, "t-fast", "⠋ Thinking... (esc to cancel, 1s)", 1_000);
    // 3 quiet samples over 10s (Unknown title) complete turn 1
    assert!(engine.apply_screen_fallback(&mut map, "t-fast", screen_v1, 2_000).is_none());
    assert!(engine.apply_screen_fallback(&mut map, "t-fast", screen_v1, 7_200).is_none());
    assert!(engine.apply_screen_fallback(&mut map, "t-fast", screen_v1, 12_500).is_some());
    assert_eq!(map["t-fast"].turn, 1);
    engine.apply_user_ack(&mut map, "t-fast", 13_000);

    // User presses Enter at t=14_000 -> prompt echoes at t=15_500 -> MUST NOT immediately mark done!
    assert!(engine.apply_user_prompt_submitted(&map, "t-fast", 14_000));
    let prompt_echo = "Answer 1\n> Run full test suite\n> Type your message\n~/wt";
    assert!(engine
        .apply_screen_fallback(&mut map, "t-fast", prompt_echo, 15_500)
        .is_none());
    assert_eq!(map["t-fast"].status.as_ref().unwrap().state, "idle");
    assert_eq!(map["t-fast"].turn, 1);

    // Once Gemini truly finishes and title confirms `◇ Ready`, 2 quiet samples >= 3s apart complete turn 2!
    map.get_mut("t-fast").unwrap().title = "\u{25C7}  Ready (wt)".into();
    let answer_v2 = "Answer 2 completed cleanly!\n> Type your message\n~/wt";
    assert!(engine.apply_screen_fallback(&mut map, "t-fast", answer_v2, 20_000).is_none());
    assert!(engine.apply_screen_fallback(&mut map, "t-fast", answer_v2, 23_200).is_some());
    assert_eq!(map["t-fast"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-fast"].turn, 2);
}

#[test]
fn dropped_after_agent_recovers_fast_when_title_is_ready_and_screen_quiet() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    let mut term = make_gemini_term("t-drop", "K:\\proj\\wt");
    term.title = "\u{2726}  Working\u{2026} (wt)".into();
    map.insert("t-drop".into(), term);
    hook_before_agent(&mut engine, &mut map, "t-drop", 1_000);

    // AfterAgent hook dropped, but Gemini CLI flips OSC 0 title to `◇ Ready` at t=9_500!
    map.get_mut("t-drop").unwrap().title = "\u{25C7}  Ready (wt)".into();
    let done_screen = "All done!\n> Type your message or @path/to/file\n";

    // Sample 1 at t=9_500 (past 8s min silence) -> pending 4s quiet confirm
    assert!(engine.apply_screen_fallback(&mut map, "t-drop", done_screen, 9_500).is_none());
    assert_eq!(map["t-drop"].status.as_ref().unwrap().state, "working");

    // Sample 2 at t=13_700 (>= 4s identical) -> recovers cleanly to `done` in ~13s instead of 60s!
    let res = engine.apply_screen_fallback(&mut map, "t-drop", done_screen, 13_700);
    assert!(res.is_some());
    assert_eq!(map["t-drop"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-drop"].turn, 1);
}

#[test]
fn shell_hosted_gemini_stays_protected_when_foreground_switches_to_child_process() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    let mut labels = HashMap::new();
    labels.insert("jjdr.agent".into(), "shell".into());
    labels.insert("jjdr.worktree".into(), normalize_path("K:\\proj\\wt"));
    let term = Terminal {
        address: "t-pwsh-gem".into(),
        name: Some("shell-1".into()),
        labels,
        argv: vec!["pwsh.exe".into()],
        cwd: "K:\\proj\\wt".into(),
        state: "live".into(),
        created_ms: 1_000,
        finished_ms: None,
        exit_code: None,
        signal: None,
        screen: String::new(),
        cols: 120,
        rows: 40,
        status: None,
        status_ms: None,
        turn: 0,
        title: "\u{2726}  Working\u{2026} (wt)".into(),
        template: None,
        keep: true,
        pid: Some(99),
        parent: None,
        reason: None,
        foreground: Some(Foreground {
            pid: 100,
            name: "node.exe".into(),
            argv: vec!["node".into(), "gemini-cli/bundle/gemini.js".into()],
            cwd: "K:\\proj\\wt".into(),
        }),
    };
    map.insert("t-pwsh-gem".into(), term);
    hook_before_agent(&mut engine, &mut map, "t-pwsh-gem", 1_000);

    // Child shell runs `cargo.exe` -> foreground no longer mentions gemini, and native emits ghost done!
    let mut child_snap = map["t-pwsh-gem"].clone();
    child_snap.foreground = Some(Foreground {
        pid: 200,
        name: "cargo.exe".into(),
        argv: vec!["cargo".into(), "test".into()],
        cwd: "K:\\proj\\wt".into(),
    });
    child_snap.status = Some(Status {
        state: "done".into(),
        app: Some("pwsh".into()),
        kind: None,
        msg: None,
        progress: None,
        title: None,
    });
    child_snap.status_ms = Some(5_000);
    child_snap.turn = 1;

    engine.observe_native_terminal(&mut child_snap, 5_000);
    assert_eq!(child_snap.status.as_ref().unwrap().state, "working");
    assert_eq!(child_snap.turn, 0);
}

#[test]
fn diagnostics_report_osc0_title_signal_and_pending_done_verify_flag() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    let mut term = make_gemini_term("t-diag", "K:\\proj\\wt");
    term.title = "\u{2726}  Working\u{2026} (wt)".into();
    map.insert("t-diag".into(), term);
    hook_before_agent(&mut engine, &mut map, "t-diag", 1_000);

    let d1 = engine.diagnostics_for_terminals(&map);
    assert_eq!(d1.len(), 1);
    assert_eq!(d1[0].title_signal, "working");
    assert!(!d1[0].pending_done_verify);

    map.get_mut("t-diag").unwrap().title = "\u{25C7}  Ready (wt)".into();
    hook_after_agent(&mut engine, &mut map, "t-diag", "Finished", 5_000);
    let d2 = engine.diagnostics_for_terminals(&map);
    assert_eq!(d2[0].title_signal, "ready");
    assert!(d2[0].pending_done_verify);
}
