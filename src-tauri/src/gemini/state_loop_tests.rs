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
        .is_none());
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", done_open_pane, 8_000)
        .is_some());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-gem"].turn, 1);

    // User stamps CLEARED at t=9_000 (right pane closes 560ms later!)
    assert!(engine.apply_user_ack(&mut map, "t-gem", 9_000));
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "idle");

    // t=10_500 (within 4s Re-anchor window): right pane closed, box resized, footer drifted + transient spinner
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
        .apply_screen_fallback(&mut map, "t-gem", redraw_within_reanchor, 10_500)
        .is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "idle");
    assert_eq!(map["t-gem"].turn, 1);

    // t=15_000 & t=19_000 (after 4s window): footer drifts + background MCP/Braille -> NEVER loops to working/done!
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
        .apply_screen_fallback(&mut map, "t-gem", later_drift_1, 15_000)
        .is_none());
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", done_open_pane, 19_000)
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
        .is_none());
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Done turn 1.\n> Type your message or @path/to/file\n",
            7_000,
        )
        .is_some());
    assert!(engine.apply_user_ack(&mut map, "t-gem", 8_000));
    // Re-anchor settled screen at t=9_000
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Done turn 1.\n> Type your message or @path/to/file\n",
            9_000,
        )
        .is_none());

    // t=15_000 (past 4s re-anchor): 1-frame phantom spinner flickers with different text -> MUST stay idle (pending)!
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Background check started\n⠋ Checking updates... (esc to cancel, 1s)\n",
            15_000,
        )
        .is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "idle");
    assert_eq!(map["t-gem"].turn, 1);

    // t=18_000: Flicker disappears and prompt is back -> pending resets, NEVER becomes working or done(T2)!
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Background check complete\n> Type your message or @path/to/file\n",
            18_000,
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
        .is_none());
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", "Turn 1 done.\n> Type your message\n", 7_000)
        .is_some());
    assert!(engine.apply_user_ack(&mut map, "t-gem", 8_000));
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", "Turn 1 done.\n> Type your message\n", 9_000)
        .is_none());

    // External terminal submits new prompt at t=14_000:
    // Tick 1 at t=14_000 -> pending confirmation
    let working_turn_2 = "> Refactor payment gateway\n⠋ Reading src/pay.ts... (esc to cancel, 2s)\n";
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", working_turn_2, 14_000)
        .is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "idle");

    // Tick 2 at t=14_800 (< 1.5s) -> still waiting
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", working_turn_2, 14_800)
        .is_none());

    // Tick 3 at t=16_000 (>= 1.5s since tick 1) -> CONFIRMED working!
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", working_turn_2, 16_000)
        .is_some());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "working");

    // Turn 2 finishes -> 2-tick quiescence -> done + turn=2!
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Refactored payment gateway.\n> Type your message\n",
            20_000,
        )
        .is_none());
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Refactored payment gateway.\n> Type your message\n",
            23_000,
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
        .is_none());
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", "Turn 1 done.\n> Type your message\n", 7_000)
        .is_some());
    assert!(engine.apply_user_ack(&mut map, "t-gem", 8_000));

    // User immediately types a new prompt inside jjdr at t=9_000 (even inside 4s re-anchor window!)
    assert!(engine.apply_user_prompt_submitted(&map, "t-gem", 9_000));

    // First screen observation at t=9_500 immediately transitions to working (no 2-tick delay!)
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "> Add unit tests\n⠋ Thinking... (esc to cancel, 1s)\n",
            9_500,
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
        .is_none());
    assert!(engine
        .apply_screen_fallback(
            &mut map,
            "t-gem",
            "Added 5 unit tests.\n> Type your message\n",
            15_000,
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
fn despair_t10f_ghost_native_working_done_turn_churn_after_ack_is_completely_suppressed() {
    // Exact reproduction of real-world t10f diagnostic log:
    // After user stamps CLEARED on T28, herdr-core repeatedly emits ghost native
    // `working` -> `done (T29..T36)` every 3-4s with zero user input!
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    let mut t = make_gemini_term("t10f", "K:\\proj\\wt");
    t.status = Some(Status {
        state: "done".into(),
        app: Some("gemini".into()),
        kind: None,
        msg: Some("Done".into()),
        progress: None,
        title: None,
    });
    t.status_ms = Some(100_000);
    t.turn = 28;
    map.insert("t10f".into(), t);

    // User stamps CLEARED at T28
    assert!(engine.apply_user_ack(&mut map, "t10f", 101_000));
    assert_eq!(map["t10f"].status.as_ref().unwrap().state, "idle");
    assert_eq!(map["t10f"].turn, 28);

    // Simulate 8 rounds of ghost native `working` -> `done (T29..T36)` over 4 minutes
    for round in 1u64..=8 {
        let base_ts = 101_000 + round * 10_000;
        let ghost_turn = 28 + round;

        // 3.5s later: ghost native `working`
        let mut ghost_working = make_gemini_term("t10f", "K:\\proj\\wt");
        ghost_working.status = Some(Status {
            state: "working".into(),
            app: Some("gemini".into()),
            kind: None,
            msg: Some("Ghost working".into()),
            progress: None,
            title: None,
        });
        ghost_working.status_ms = Some(base_ts + 3_500);
        ghost_working.turn = ghost_turn - 1;
        engine.observe_native_terminal(&mut ghost_working, base_ts + 3_500);
        assert_eq!(ghost_working.status.as_ref().unwrap().state, "idle");
        assert_eq!(ghost_working.turn, 28);

        // Another 3.5s later: ghost native `done` with incremented turn!
        let mut ghost_done = make_gemini_term("t10f", "K:\\proj\\wt");
        ghost_done.status = Some(Status {
            state: "done".into(),
            app: Some("gemini".into()),
            kind: None,
            msg: Some("Ghost done".into()),
            progress: None,
            title: None,
        });
        ghost_done.status_ms = Some(base_ts + 7_000);
        ghost_done.turn = ghost_turn;
        engine.observe_native_terminal(&mut ghost_done, base_ts + 7_000);
        assert_eq!(ghost_done.status.as_ref().unwrap().state, "idle");
        assert_eq!(
            ghost_done.turn, 28,
            "turn must stay pinned at 28 despite ghost native T{}",
            ghost_turn
        );
    }

    // Now the user ACTUALLY submits a new prompt inside jjdr!
    assert!(engine.apply_user_prompt_submitted(&map, "t10f", 300_000));

    // Stale pre-prompt native `done (T36)` arriving before `working` must STILL stay idle(T28)!
    let mut stale_done = make_gemini_term("t10f", "K:\\proj\\wt");
    stale_done.status = Some(Status {
        state: "done".into(),
        app: Some("gemini".into()),
        kind: None,
        msg: Some("Stale done".into()),
        progress: None,
        title: None,
    });
    stale_done.status_ms = Some(300_100);
    stale_done.turn = 36;
    engine.observe_native_terminal(&mut stale_done, 300_100);
    assert_eq!(stale_done.status.as_ref().unwrap().state, "idle");
    assert_eq!(stale_done.turn, 28);

    // Genuine native `working` after prompt submission unlocks immediately!
    let mut real_working = make_gemini_term("t10f", "K:\\proj\\wt");
    real_working.status = Some(Status {
        state: "working".into(),
        app: Some("gemini".into()),
        kind: None,
        msg: Some("Running real task".into()),
        progress: None,
        title: None,
    });
    real_working.status_ms = Some(300_500);
    real_working.turn = 36;
    engine.observe_native_terminal(&mut real_working, 300_500);
    assert_eq!(real_working.status.as_ref().unwrap().state, "working");

    // Genuine native `done (T37)` after real work finishes opens once cleanly!
    let mut real_done = make_gemini_term("t10f", "K:\\proj\\wt");
    real_done.status = Some(Status {
        state: "done".into(),
        app: Some("gemini".into()),
        kind: None,
        msg: Some("Real task complete".into()),
        progress: None,
        title: None,
    });
    real_done.status_ms = Some(310_000);
    real_done.turn = 37;
    engine.observe_native_terminal(&mut real_done, 310_000);
    assert_eq!(real_done.status.as_ref().unwrap().state, "done");
    assert_eq!(real_done.turn, 37);
}

#[test]
fn native_idle_cannot_overwrite_unacked_done_or_reset_synthetic_turn() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    // Hook reports BeforeAgent -> AfterAgent (turn=1, done)
    engine.apply_event(
        &mut map,
        "t-gem",
        "",
        "",
        Status {
            state: "working".into(),
            app: Some("gemini".into()),
            kind: None,
            msg: Some("Thinking...".into()),
            progress: None,
            title: None,
        },
        false,
        1_000,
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
            msg: Some("Completed".into()),
            progress: None,
            title: None,
        },
        true,
        5_000,
        GeminiStatusSource::Hook,
        "AfterAgent",
    );
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-gem"].turn, 1);

    // 1s later herdr-core emits native `idle` with turn=0 -> MUST NOT erase `done` or turn=1!
    let mut native_idle = make_gemini_term("t-gem", "K:\\proj\\wt");
    native_idle.status = Some(Status {
        state: "idle".into(),
        app: Some("gemini".into()),
        kind: None,
        msg: None,
        progress: None,
        title: None,
    });
    native_idle.status_ms = Some(6_000);
    native_idle.turn = 0;
    engine.observe_native_terminal(&mut native_idle, 6_000);
    assert_eq!(native_idle.status.as_ref().unwrap().state, "done");
    assert_eq!(native_idle.turn, 1);
}

#[test]
fn hook_authorized_session_recovers_to_done_when_after_agent_hook_drops() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    // BeforeAgent hook puts session into working + hook_authority
    engine.apply_event(
        &mut map,
        "t-gem",
        "",
        "",
        Status {
            state: "working".into(),
            app: Some("gemini".into()),
            kind: None,
            msg: Some("Thinking...".into()),
            progress: None,
            title: None,
        },
        false,
        1_000,
        GeminiStatusSource::Hook,
        "BeforeAgent",
    );
    assert!(engine.has_hook_authority("t-gem"));

    let idle_screen = "All done!\n> Type your message or @path/to/file\n~/wt (main)";
    // Too soon (< 12s silence since hook) -> stays working
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", idle_screen, 10_000)
        .is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "working");

    // 1st observation after >= 12s silence -> arms 2-tick confirmation
    assert!(engine
        .apply_screen_fallback(&mut map, "t-gem", idle_screen, 14_000)
        .is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "working");

    // 2nd observation >= 10s later with identical fingerprint -> promotes cleanly to `done` (turn=1)
    let res = engine.apply_screen_fallback(&mut map, "t-gem", idle_screen, 25_000);
    assert!(res.is_some());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-gem"].turn, 1);
}

#[test]
fn after_agent_without_before_agent_after_user_prompt_completes_and_bumps_turn() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    // Turn 1 done & acked
    engine.apply_event(
        &mut map,
        "t-gem",
        "",
        "",
        Status {
            state: "done".into(),
            app: Some("gemini".into()),
            kind: None,
            msg: Some("Turn 1".into()),
            progress: None,
            title: None,
        },
        true,
        1_000,
        GeminiStatusSource::Hook,
        "AfterAgent",
    );
    engine.apply_user_ack(&mut map, "t-gem", 2_000);
    assert_eq!(map["t-gem"].turn, 1);

    // User submits prompt, BeforeAgent missed, AfterAgent arrives directly
    assert!(engine.apply_user_prompt_submitted(&map, "t-gem", 3_000));
    let res = engine.apply_event(
        &mut map,
        "t-gem",
        "",
        "",
        Status {
            state: "done".into(),
            app: Some("gemini".into()),
            kind: None,
            msg: Some("Turn 2".into()),
            progress: None,
            title: None,
        },
        true,
        5_000,
        GeminiStatusSource::Hook,
        "AfterAgent",
    );
    assert!(res.is_some());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-gem"].turn, 2);
}

#[test]
fn fast_screen_only_turn_after_user_prompt_with_changed_screen_completes() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    let screen_v1 = "Answer 1\n> Type your message\n~/wt";
    let screen_v2 = "Answer 2 completed!\n> Type your message\n~/wt";

    // Seed turn 1 via screen + ack
    engine.apply_screen_fallback(&mut map, "t-gem", "⠋ Thinking... (esc to cancel, 1s)", 1_000);
    engine.apply_screen_fallback(&mut map, "t-gem", screen_v1, 2_000);
    engine.apply_screen_fallback(&mut map, "t-gem", screen_v1, 5_000);
    assert_eq!(map["t-gem"].turn, 1);
    engine.apply_user_ack(&mut map, "t-gem", 6_000);

    // User submits a prompt and Gemini finishes before any poll sees the spinner
    assert!(engine.apply_user_prompt_submitted(&map, "t-gem", 10_000));
    let res = engine.apply_screen_fallback(&mut map, "t-gem", screen_v2, 12_000);
    assert!(res.is_some());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "done");
    assert_eq!(map["t-gem"].turn, 2);
}

#[test]
fn two_tick_hook_done_fallback_returns_recheck_delay_on_first_observation() {
    let mut engine = GeminiStateEngine::new();
    let mut map = HashMap::new();
    map.insert("t-gem".into(), make_gemini_term("t-gem", "K:\\proj\\wt"));

    engine.apply_event(
        &mut map,
        "t-gem",
        "",
        "",
        Status {
            state: "working".into(),
            app: Some("gemini".into()),
            kind: None,
            msg: Some("Thinking...".into()),
            progress: None,
            title: None,
        },
        false,
        1_000,
        GeminiStatusSource::Hook,
        "BeforeAgent",
    );

    let idle_screen = "All done!\n> Type your message or @path/to/file\n~/wt (main)";
    let hash = crate::gemini::fingerprint::compute_stable_screen_fingerprint(idle_screen);
    let analysis =
        crate::gemini::screen::analyze_gemini_screen_detailed(idle_screen, Some("working"));

    // 1st tick after >= 12s silence returns None transition + Some(recheck_after_ms >= 10s)
    let out1 = engine.apply_screen_fallback_preparsed_with_recheck(
        &mut map,
        "t-gem",
        hash,
        analysis.clone(),
        14_000,
    );
    assert!(out1.transition.is_none());
    assert!(out1.recheck_after_ms.unwrap_or(0) >= 10_000);

    // 2nd tick >= 10s later completes transition with no further recheck
    let out2 = engine.apply_screen_fallback_preparsed_with_recheck(
        &mut map,
        "t-gem",
        hash,
        analysis,
        25_000,
    );
    assert!(out2.transition.is_some());
    assert!(out2.recheck_after_ms.is_none());
    assert_eq!(map["t-gem"].status.as_ref().unwrap().state, "done");
}
