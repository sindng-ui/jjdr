use super::*;

#[test]
fn maps_before_agent_notification_and_after_agent_accurately() {
    let before = GeminiHookPacket {
        hook_event_name: "BeforeAgent".into(),
        ..Default::default()
    };
    let (st, bump) = map_hook_packet_to_status(&before).unwrap();
    assert_eq!(st.state, "working");
    assert!(!bump);

    let notif = GeminiHookPacket {
        hook_event_name: "Notification".into(),
        notification_type: "ToolPermission".into(),
        message: "Allow run_shell_command?".into(),
        ..Default::default()
    };
    let (st, bump) = map_hook_packet_to_status(&notif).unwrap();
    assert_eq!(st.state, "blocked");
    assert_eq!(st.kind.as_deref(), Some("permission"));
    assert!(!bump);

    let after = GeminiHookPacket {
        hook_event_name: "AfterAgent".into(),
        prompt_response: "Implemented the requested change.\nAll tests pass.".into(),
        ..Default::default()
    };
    let (st, bump) = map_hook_packet_to_status(&after).unwrap();
    assert_eq!(st.state, "done");
    assert_eq!(st.msg.as_deref(), Some("Implemented the requested change."));
    assert!(bump);
}

#[test]
fn validates_loopback_token_strictly() {
    let expected = "sec-token-123";
    let bad = GeminiHookPacket {
        token: "wrong-token".into(),
        hook_event_name: "BeforeAgent".into(),
        ..Default::default()
    };
    assert!(!verify_packet_token(&bad, expected));
    assert!(!verify_packet_token(&bad, ""));

    let good = GeminiHookPacket {
        token: expected.into(),
        hook_event_name: "AfterAgent".into(),
        prompt_response: "Ready!".into(),
        ..Default::default()
    };
    assert!(verify_packet_token(&good, expected));

    let ov = build_override(
        map_hook_packet_to_status(&good).unwrap().0,
        1_700_000_000_000,
        2,
        GeminiStatusSource::Hook,
        "AfterAgent",
    );
    assert_eq!(ov.status.state, "done");
    assert_eq!(ov.synthetic_turn, 2);
    assert_eq!(ov.source, GeminiStatusSource::Hook);
}

#[test]
fn distinguishes_permission_vs_question_notifications_and_fallbacks() {
    let q = GeminiHookPacket {
        hook_event_name: "Notification".into(),
        notification_type: "UserPrompt".into(),
        message: "Which port should the server listen on?".into(),
        ..Default::default()
    };
    let (st, bump) = map_hook_packet_to_status(&q).unwrap();
    assert_eq!(st.state, "blocked");
    assert_eq!(st.kind.as_deref(), Some("question"));
    assert!(!bump);

    let empty_perm = GeminiHookPacket {
        hook_event_name: "Notification".into(),
        notification_type: "ToolPermission".into(),
        message: "".into(),
        ..Default::default()
    };
    let (st, _) = map_hook_packet_to_status(&empty_perm).unwrap();
    assert_eq!(st.kind.as_deref(), Some("permission"));
    assert_eq!(st.msg.as_deref(), Some("Tool permission required"));

    let empty_after = GeminiHookPacket {
        hook_event_name: "AfterAgent".into(),
        prompt_response: "   \n  ".into(),
        ..Default::default()
    };
    let (st, bump) = map_hook_packet_to_status(&empty_after).unwrap();
    assert_eq!(st.state, "done");
    assert_eq!(st.msg.as_deref(), Some("Turn complete"));
    assert!(bump);
}

#[test]
fn maps_session_events_and_ignores_unknown_events() {
    let s = GeminiHookPacket {
        hook_event_name: "SessionStart".into(),
        ..Default::default()
    };
    let (st, bump) = map_hook_packet_to_status(&s).unwrap();
    assert_eq!(st.state, "idle");
    assert!(!bump);

    let unknown = GeminiHookPacket {
        hook_event_name: "PreCompress".into(),
        ..Default::default()
    };
    assert!(map_hook_packet_to_status(&unknown).is_none());
}
