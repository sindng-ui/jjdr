use super::*;
use crate::git::worktree::normalize_path;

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

#[test]
fn despair_cleared_stamp_absorbs_pane_close_redraw_footer_drift_and_never_loops() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    // Turn 1: working -> done
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "⠋ Implementing feature... (esc to cancel, 3s)\n",
            1_000,
        )
        .is_some());
    let done_open_pane = "\
✦ Completed refactoring cleanly.
╭──────────────────────────────────────────╮
│ >   Type your message or @path/to/file   │
╰──────────────────────────────────────────╯
~/proj/wt (main*)   no sandbox   gemini-2.5-pro (98% context left)
? for shortcuts
";
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", done_open_pane, 5_000)
        .is_some());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-gem"].turn, 1);

    // User stamps CLEARED at t=6_000 (right pane closes 560ms later!)
    assert!(engine.apply_user_ack(&mut map, "t-gem", 6_000));
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "idle");

    // t=7_500 (within 4s Re-anchor window): right pane closed, box resized, footer drifted + transient spinner
    let redraw_within_reanchor = "\
✦ Completed refactoring cleanly.
⠋ Syncing workspace metadata... (esc to cancel, 1s)
╭──────────────────────────────────────────────────────────────────╮
│ >   Type your message or @path/to/file                           │
╰──────────────────────────────────────────────────────────────────╯
~/proj/wt (main*)   no sandbox   gemini-2.5-pro (97% context left)
Using: 2 GEMINI.md files | 3 MCP servers
? for shortcuts   12:34:56
";
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", redraw_within_reanchor, 7_500)
        .is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "idle");
    assert_eq!(map["t-gem"].turn, 1);

    // t=11_000 & t=15_000 (after 4s window): footer drifts + background MCP/Braille -> NEVER loops to working/done!
    let later_drift_1 = "\
✦ Completed refactoring cleanly.
⠙ Connecting to MCP servers... (1/2)
╭──────────────────────────────────────────────────────────────────╮
│ >   Type your message or @path/to/file                           │
╰──────────────────────────────────────────────────────────────────╯
~/proj/wt (main*)   no sandbox   gemini-2.5-pro (96% context left)
? for shortcuts   12:35:04
";
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", later_drift_1, 11_000)
        .is_none());
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", done_open_pane, 15_000)
        .is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "idle");
    assert_eq!(map["t-gem"].turn, 1);
}

#[test]
fn despair_unprompted_single_tick_spinner_flicker_after_ack_never_triggers_working_or_done() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "⠋ Initial task... (esc to cancel, 2s)\n",
            1_000,
        )
        .is_some());
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Done turn 1.\n> Type your message or @path/to/file\n",
            4_000,
        )
        .is_some());
    assert!(engine.apply_user_ack(&mut map, "t-gem", 5_000));
    // Re-anchor settled screen at t=6_000
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Done turn 1.\n> Type your message or @path/to/file\n",
            6_000,
        )
        .is_none());

    // t=12_000 (past 4s re-anchor): 1-frame phantom spinner flickers with different text -> MUST stay idle (pending)!
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Background check started\n⠋ Checking updates... (esc to cancel, 1s)\n",
            12_000,
        )
        .is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "idle");
    assert_eq!(map["t-gem"].turn, 1);

    // t=15_000: Flicker disappears and prompt is back -> pending resets, NEVER becomes working or done(T2)!
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Background check complete\n> Type your message or @path/to/file\n",
            15_000,
        )
        .is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "idle");
    assert_eq!(map["t-gem"].turn, 1);
}

#[test]
fn external_terminal_genuine_2_tick_work_after_ack_still_detects_working_and_done() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    // Turn 1 complete & cleared
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", "⠋ Turn 1... (esc to cancel, 2s)\n", 1_000)
        .is_some());
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", "Turn 1 done.\n> Type your message\n", 4_000)
        .is_some());
    assert!(engine.apply_user_ack(&mut map, "t-gem", 5_000));
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", "Turn 1 done.\n> Type your message\n", 6_000)
        .is_none());

    // External terminal submits new prompt at t=11_000:
    // Tick 1 at t=11_000 -> pending confirmation
    let working_turn_2 = "> Refactor payment gateway\n⠋ Reading src/pay.ts... (esc to cancel, 2s)\n";
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", working_turn_2, 11_000)
        .is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "idle");

    // Tick 2 at t=11_800 (< 1.5s) -> still waiting
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", working_turn_2, 11_800)
        .is_none());

    // Tick 3 at t=13_000 (>= 1.5s since tick 1) -> CONFIRMED working!
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", working_turn_2, 13_000)
        .is_some());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "working");

    // Turn 2 finishes -> done + turn=2!
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Refactored payment gateway.\n> Type your message\n",
            20_000,
        )
        .is_some());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-gem"].turn, 2);
}

#[test]
fn jjdr_user_prompt_submission_unlocks_ack_immediately_for_genuine_new_turn() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", "⠋ Turn 1... (esc to cancel, 2s)\n", 1_000)
        .is_some());
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", "Turn 1 done.\n> Type your message\n", 4_000)
        .is_some());
    assert!(engine.apply_user_ack(&mut map, "t-gem", 5_000));

    // User immediately types a new prompt inside jjdr at t=6_000 (even inside 4s re-anchor window!)
    assert!(engine.apply_user_prompt_submitted(&map, "t-gem", 6_000));

    // First screen observation at t=6_500 immediately transitions to working (no 2-tick delay!)
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "> Add unit tests\n⠋ Thinking... (esc to cancel, 1s)\n",
            6_500,
        )
        .is_some());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "working");

    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Added 5 unit tests.\n> Type your message\n",
            12_000,
        )
        .is_some());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-gem"].turn, 2);
}

#[test]
fn transition_ring_buffer_is_bounded_and_exposed_in_diagnostics() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    for i in 0u64..10 {
        let base = 1_000 + i * 10_000;
        engine.apply_event(
            &mut map,
            "t-gem",
            "",
            "",
            Status {
                state: "working".into(),
                app: Some("gemini".into()),
                kind: None,
                msg: Some("Work".into()),
                progress: None,
                title: None,
            },
            false,
            base,
            GeminiStatusSource::Hook,
            "BeforeAgent",
        );
        engine.apply_event(
            &mut map,
            "t-gem",
            "",
            "",
            Status {
                state: "done".into(),
                app: Some("gemini".into()),
                kind: None,
                msg: Some("Done".into()),
                progress: None,
                title: None,
            },
            true,
            base + 2_000,
            GeminiStatusSource::Hook,
            "AfterAgent",
        );
        engine.apply_user_ack(&mut map, "t-gem", base + 3_000);
    }

    let diags = engine.diagnostics_for_terminals(&map);
    assert_eq!(diags.len(), 1);
    assert_eq!(diags[0].recent_transitions.len(), 12);
    assert_eq!(diags[0].recent_transitions.last().unwrap().event, "user_acked");
}

#[test]
fn native_done_race_within_ack_grace_does_not_reopen_cleared_card() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    engine.apply_event(
        &mut map,
        "t-gem",
        "",
        "",
        Status {
            state: "done".into(),
            app: Some("gemini".into()),
            kind: None,
            msg: Some("Done".into()),
            progress: None,
            title: None,
        },
        true,
        5_000,
        GeminiStatusSource::Hook,
        "AfterAgent",
    );
    assert!(engine.apply_user_ack(&mut map, "t-gem", 6_000));

    // Racing native `done` arriving 400ms after user_ack must NOT overwrite idle!
    let mut racing_done = make_gemini_term("t-gem", "K:\\proj\\wt");
    racing_done.status = Some(Status {
        state: "done".into(),
        app: Some("gemini".into()),
        kind: None,
        msg: Some("Native done".into()),
        progress: None,
        title: None,
    });
    racing_done.status_ms = Some(6_400);
    engine.overlay_terminal(&mut racing_done);
    assert_eq!(racing_done.status.as_ref().unwrap().state, "idle");

    // Genuine newer native `working` still yields cleanly
    let mut fresh_working = make_gemini_term("t-gem", "K:\\proj\\wt");
    fresh_working.status = Some(Status {
        state: "working".into(),
        app: Some("gemini".into()),
        kind: None,
        msg: Some("Native working".into()),
        progress: None,
        title: None,
    });
    fresh_working.status_ms = Some(10_000);
    engine.overlay_terminal(&mut fresh_working);
    assert_eq!(fresh_working.status.as_ref().unwrap().state, "working");
}
